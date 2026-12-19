import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation, type FulfillmentStatus, type Prisma } from '@nexora/db'
import { integrationDef, type EndpointId } from '@nexora/shared'
import type { Logger } from 'pino'
import type { Config } from '../../config/env'
import { CONFIG, LOGGER, PrismaService } from '../../core/providers'
import { AutomationEventsService, type NewEvent } from '../../automations/automation-events.service'
import { automationActive } from '../../automations/state'
import { EventsService } from '../../events/events.service'
import { CredentialsService } from '../credentials.service'
import { IntegrationLogService, type LogEntry } from '../integration-log.service'
import { ProviderError, type FetchLike } from '../provider-http'
import { ShopifyClient, legacyId, type ShopifyCredentials } from './shopify.client'
import { fulfillmentStage, orderFields } from './shopify.mapper'
import {
  CHECK,
  INVENTORY_ITEM,
  ORDERS_PAGE,
  ORDER_BY_ID,
  PRODUCTS_PAGE,
  PRODUCT_BY_ID,
  PROTECTED_PROBE,
  WEBHOOKS_LIST,
  WEBHOOK_CREATE,
  WEBHOOK_DELETE,
  WEBHOOK_TOPICS,
  type PageInfo,
  type ShopifyOrder,
  type ShopifyProduct
} from './shopify.queries'

export const SHOPIFY_WEBHOOK_PATH = '/api/v1/webhooks/shopify'

/** Screens that show Shopify data. */
export const ORDER_DEPENDENTS: EndpointId[] = ['orders.list', 'orders.counts', 'orders.get', 'dashboard.summary', 'dashboard.activity']
const PRODUCT_DEPENDENTS: EndpointId[] = ['ads.products']
const INTEGRATION_SCREENS: EndpointId[] = ['integrations.list', 'automations.list', 'whatsapp.routing', 'ai.settings', 'notifications.settings']

/** Non-secret facts about the Shopify connection, kept in Integration.meta. */
export interface ShopifyMeta {
  shop?: { name: string; domain: string; currency: string; timezone: string }
  scopes?: string[]
  protectedData?: 'available' | 'withheld' | 'unknown'
  webhooks?: { mode: 'webhooks' | 'polling'; address: string | null; topics: string[]; error: string | null }
  cursors?: { orders?: string; products?: string; productsFullAt?: string }
  /** Which fields stored orders and products have; an older number means one full re-read. */
  dataVersion?: number
  lastSync?: { at: string; orders: number; products: number }
  notes?: { tone: 'info' | 'warning'; text: string }[]
}

export interface CheckOutcome {
  ok: boolean
  message: string
}

/** Shopify can't reach localhost: without a public https address, NEXORA polls on this schedule. */
export const POLL_MINUTES = 5
/** 2: tax, refunds, returned quantities and product descriptions (Phase 5). */
const DATA_VERSION = 2
/** With webhooks working, a slower poll still catches anything a webhook missed. */
export const RECONCILE_MINUTES = 30

/**
 * Shopify Admin GraphQL integration (API 2026-10). Everything here runs on the server: the access
 * token is fetched, cached encrypted, and used only inside this service.
 */
@Injectable()
export class ShopifyService {
  /** Tests replace the network here. */
  fetchImpl: FetchLike | undefined

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(AutomationEventsService) private readonly automationEvents: AutomationEventsService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  /* ------------------------------------------------------------ connection ---- */

  async credentialsFor(businessId: string): Promise<ShopifyCredentials & { enabled: boolean; status: string; meta: ShopifyMeta }> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'shopify' } } })
    if (!row || row.status === 'disconnected') throw new ProviderError('auth', 'Connect Shopify first.')
    const settings = (row.settings ?? {}) as Record<string, string>
    const secrets = await this.credentials.reveal(businessId, 'shopify')
    return {
      storeDomain: settings.storeDomain ?? '',
      clientId: settings.clientId,
      clientSecret: secrets.clientSecret,
      accessToken: secrets.accessToken,
      enabled: row.enabled,
      status: row.status,
      meta: (row.meta ?? {}) as ShopifyMeta
    }
  }

  client(businessId: string, creds: ShopifyCredentials): ShopifyClient {
    return new ShopifyClient(
      creds,
      {
        get: () => this.credentials.readIssued(businessId, 'shopify', 'accessToken'),
        set: (value, expiresAt) => this.credentials.saveIssued(businessId, 'shopify', 'accessToken', value, expiresAt),
        clear: () => this.credentials.clearIssued(businessId, 'shopify')
      },
      { fetch: this.fetchImpl, log: this.historyFor(businessId) }
    )
  }

  /** Every failure goes to the history; routine successful sync reads don't, or polling would drown it. */
  private historyFor(businessId: string): (e: LogEntry) => void {
    const record = this.logs.recorder(businessId, 'shopify')
    return (e) => {
      if (e.ok && e.action.startsWith('shopify.sync.') && !e.message) return
      record(e)
    }
  }

  /** On disconnect: asks Shopify to stop sending events to NEXORA. Best effort, never blocks disconnecting. */
  async unregisterWebhooks(businessId: string): Promise<void> {
    try {
      const creds = await this.credentialsFor(businessId)
      if (creds.meta.webhooks?.mode !== 'webhooks') return
      const client = this.client(businessId, creds)
      const { data } = await client.graphql<{ webhookSubscriptions: { nodes: { id: string; uri: string | null }[] } }>('shopify.webhooks.list', WEBHOOKS_LIST)
      for (const s of data.webhookSubscriptions.nodes) {
        if (s.uri === creds.meta.webhooks.address) await client.graphql('shopify.webhooks.delete', WEBHOOK_DELETE, { id: s.id }, { attempts: 1 })
      }
    } catch (e) {
      this.log.warn({ err: e instanceof ProviderError ? e.detail || e.userMessage : e }, 'could not remove Shopify webhooks on disconnect')
    }
  }

  /**
   * Checks the connection with Shopify and records the result: the shop, granted permissions,
   * protected customer data, and webhook registration. Only a successful check marks Shopify as
   * connected. Starts the first sync.
   */
  async check(businessId: string): Promise<CheckOutcome & { firstSync: boolean }> {
    const started = Date.now()
    const creds = await this.credentialsFor(businessId)
    const client = this.client(businessId, creds)
    const def = integrationDef('shopify')
    try {
      const { data } = await client.graphql<{ shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string; primaryDomain: { url: string } | null }; currentAppInstallation: { accessScopes: { handle: string }[] } }>('shopify.check', CHECK)
      if (data.shop.myshopifyDomain.toLowerCase() !== creds.storeDomain.toLowerCase()) {
        throw new ProviderError('invalid', `These keys belong to ${data.shop.myshopifyDomain}, not ${creds.storeDomain}.`)
      }
      const scopes = data.currentAppInstallation.accessScopes.map((s) => s.handle)
      const has = (s: string) => scopes.includes(s) || (s.startsWith('read_') && scopes.includes(s.replace('read_', 'write_')))
      const missing = (def.permissions ?? []).filter((p) => !has(p.scope))
      if (!has('read_orders') || !has('read_products')) {
        throw new ProviderError('permission', `Your Shopify app needs permission to ${!has('read_orders') ? 'see orders' : 'see products'}. Add it to the app’s version, release it, then check again.`)
      }

      // Protected customer data: Shopify withholds names, phones and addresses until access is granted.
      let protectedData: ShopifyMeta['protectedData'] = 'unknown'
      try {
        const probe = await client.graphql<{ orders: { nodes: unknown[] } }>('shopify.check.customer_data', PROTECTED_PROBE)
        protectedData = probe.denied.length ? 'withheld' : probe.data.orders.nodes.length ? 'available' : 'unknown'
      } catch (e) {
        if (!(e instanceof ProviderError && e.kind === 'permission')) throw e
        protectedData = 'withheld'
      }

      const shop = { name: data.shop.name, domain: data.shop.myshopifyDomain, currency: data.shop.currencyCode, timezone: data.shop.ianaTimezone }
      const storeUrl = (data.shop.primaryDomain?.url ?? `https://${shop.domain}`).replace(/\/$/, '').slice(0, 255)
      await this.db.store.upsert({
        where: { businessId_domain: { businessId, domain: shop.domain } },
        create: { businessId, domain: shop.domain, name: shop.name.slice(0, 191), currency: shop.currency, timezone: shop.timezone, url: storeUrl },
        update: { name: shop.name.slice(0, 191), currency: shop.currency, timezone: shop.timezone, url: storeUrl }
      })

      const webhooks = await this.registerWebhooks(client, creds)
      const notes: ShopifyMeta['notes'] = []
      if (missing.length) notes.push({ tone: 'warning', text: `Missing permissions: ${missing.map((m) => m.label.toLowerCase()).join(', ')}. Those features stay off until you add them to the app.` })
      if (protectedData === 'withheld') notes.push({ tone: 'warning', text: 'Shopify is hiding customer names, phone numbers and addresses from this app. Request protected customer data access in the Dev Dashboard to see them.' })
      if (webhooks.mode === 'polling') notes.push({ tone: 'info', text: webhooks.error ?? `Live updates need a public web address. Until then NEXORA checks Shopify for changes every ${POLL_MINUTES} minutes.` })

      const firstSync = !creds.meta.cursors?.orders
      const meta: ShopifyMeta = { ...creds.meta, shop, scopes, protectedData, webhooks, notes }
      await this.db.integration.update({
        where: { businessId_kind: { businessId, kind: 'shopify' } },
        data: { status: 'connected', checkedAt: new Date(), lastError: null, account: shop.domain, meta: meta as Prisma.InputJsonValue }
      })
      await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      void this.logs.record(businessId, 'shopify', { action: 'shopify.connected', ok: true, durationMs: Date.now() - started, message: `Connected to ${shop.name}` })
      return { ok: true, message: `Connected to ${shop.name}.${missing.length ? ' Some permissions are missing — see the notes.' : ''}`, firstSync }
    } catch (e) {
      const message = e instanceof ProviderError ? e.userMessage : 'NEXORA couldn’t check the connection. Please try again.'
      if (!(e instanceof ProviderError)) this.log.error({ err: e }, 'shopify check failed')
      else this.log.warn({ kind: e.kind, status: e.httpStatus, detail: e.detail }, 'shopify check failed')
      // A temporary outage doesn't undo a connection that was working.
      const temporary = e instanceof ProviderError && e.retryable && creds.status === 'connected'
      await this.db.integration.update({
        where: { businessId_kind: { businessId, kind: 'shopify' } },
        data: { status: temporary ? 'connected' : 'error', checkedAt: new Date(), lastError: message.slice(0, 500) }
      })
      await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      return { ok: false, message, firstSync: false }
    }
  }

  /**
   * Subscribes the app to the webhook topics NEXORA uses, pointing at this server. Removes this
   * app's subscriptions for those topics that point elsewhere (e.g. an old tunnel address). Shopify
   * only shows an app its own subscriptions, so nothing else on the store is touched.
   */
  private async registerWebhooks(client: ShopifyClient, creds: ShopifyCredentials): Promise<NonNullable<ShopifyMeta['webhooks']>> {
    const base = this.config.webhookBase
    if (!base) return { mode: 'polling', address: null, topics: [], error: null }
    if (!creds.clientSecret)
      return { mode: 'polling', address: null, topics: [], error: `Add the app’s client secret to receive live updates. Until then NEXORA checks Shopify every ${POLL_MINUTES} minutes.` }
    const address = `${base}${SHOPIFY_WEBHOOK_PATH}`
    try {
      const { data } = await client.graphql<{ webhookSubscriptions: { nodes: { id: string; topic: string; uri: string | null }[] } }>('shopify.webhooks.list', WEBHOOKS_LIST)
      const existing = data.webhookSubscriptions.nodes
      const ours = new Set<string>(WEBHOOK_TOPICS)
      for (const s of existing) {
        if (ours.has(s.topic) && s.uri !== address) await client.graphql('shopify.webhooks.delete', WEBHOOK_DELETE, { id: s.id }, { attempts: 1 })
      }
      const have = new Set(existing.filter((s) => s.uri === address).map((s) => s.topic))
      const failed: string[] = []
      for (const topic of WEBHOOK_TOPICS) {
        if (have.has(topic)) continue
        const r = await client.graphql<{ webhookSubscriptionCreate: { webhookSubscription: { topic: string } | null; userErrors: { message: string }[] } }>(
          'shopify.webhooks.create',
          WEBHOOK_CREATE,
          { topic, sub: { uri: address, format: 'JSON' } },
          { attempts: 1 }
        )
        if (r.data.webhookSubscriptionCreate.webhookSubscription) have.add(topic)
        else failed.push(`${topic}: ${r.data.webhookSubscriptionCreate.userErrors.map((u) => u.message).join('; ')}`)
      }
      if (failed.length) this.log.warn({ failed }, 'some Shopify webhook subscriptions failed')
      const topics = WEBHOOK_TOPICS.filter((t) => have.has(t))
      if (!topics.length) return { mode: 'polling', address, topics, error: `Shopify didn’t accept NEXORA’s live-update address. NEXORA checks Shopify every ${POLL_MINUTES} minutes instead.` }
      return { mode: 'webhooks', address, topics, error: failed.length ? 'Some live updates couldn’t be set up; NEXORA still checks Shopify regularly.' : null }
    } catch (e) {
      this.log.warn({ err: e instanceof ProviderError ? e.detail : e }, 'Shopify webhook registration failed')
      return { mode: 'polling', address, topics: [], error: `Live updates couldn’t be set up (${e instanceof ProviderError ? e.userMessage : 'unexpected error'}). NEXORA checks Shopify every ${POLL_MINUTES} minutes instead.` }
    }
  }

  /* ------------------------------------------------------------------ sync ---- */

  private async store(businessId: string, domain: string) {
    const store = await this.db.store.findUnique({ where: { businessId_domain: { businessId, domain } } })
    if (!store) throw new ProviderError('auth', 'Check the Shopify connection first.')
    return store
  }

  /**
   * Brings orders and products up to date. Incremental (by Shopify's updated_at) after the first
   * run; resumable, because the cursor is saved after every page. Returns counts of changed rows.
   */
  async sync(businessId: string, opts: { full?: boolean } = {}): Promise<{ orders: number; products: number; skipped?: string }> {
    const started = Date.now()
    const creds = await this.credentialsFor(businessId)
    if (creds.status !== 'connected' || !creds.enabled) return { orders: 0, products: 0, skipped: 'not connected or switched off' }
    const store = await this.store(businessId, creds.storeDomain)
    const client = this.client(businessId, creds)
    const cursors = { ...creds.meta.cursors }
    const reread = opts.full || (creds.meta.dataVersion ?? 1) < DATA_VERSION
    const saveCursor = async (patch: Partial<NonNullable<ShopifyMeta['cursors']>>) => {
      Object.assign(cursors, patch)
      await this.patchMeta(businessId, { cursors })
    }
    try {
      // Stock changes don't move a product's updated_at, so without webhooks products are fully refreshed hourly.
      const stale = !cursors.productsFullAt || Date.parse(cursors.productsFullAt) < Date.now() - 3_600_000
      const productsFullDue = (creds.meta.dataVersion ?? 1) < DATA_VERSION || ((opts.full || creds.meta.webhooks?.mode !== 'webhooks') && stale)
      const products = await this.syncProducts(businessId, store.id, client, productsFullDue ? undefined : cursors.products, saveCursor)
      if (productsFullDue) await saveCursor({ productsFullAt: new Date().toISOString() })
      // "Bring in new orders" switched off: products still update (ads need them), orders don't.
      const importing = await automationActive(this.db, businessId, 'orders.sync')
      const orders = importing ? await this.syncOrders(businessId, store.id, client, reread ? undefined : cursors.orders, saveCursor) : 0
      const lastSync = { at: new Date().toISOString(), orders, products }
      if (orders || products || opts.full)
        void this.logs.record(businessId, 'shopify', { action: 'shopify.sync', ok: true, durationMs: Date.now() - started, message: `${orders} order${orders === 1 ? '' : 's'} and ${products} product${products === 1 ? '' : 's'} updated` })
      await this.db.integration.update({ where: { businessId_kind: { businessId, kind: 'shopify' } }, data: { lastSyncAt: new Date(), lastError: null } })
      await this.patchMeta(businessId, { lastSync, ...(importing ? { dataVersion: DATA_VERSION } : {}) })
      await this.events.publish(businessId, 'integration.changed', ['integrations.list'])
      return { orders, products }
    } catch (e) {
      if (e instanceof ProviderError && !e.retryable) {
        await this.db.integration.update({
          where: { businessId_kind: { businessId, kind: 'shopify' } },
          data: { status: e.kind === 'auth' ? 'error' : undefined, lastError: e.userMessage.slice(0, 500) }
        })
        await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      }
      throw e
    }
  }

  private async syncOrders(businessId: string, storeId: string, client: ShopifyClient, since: string | undefined, save: (p: { orders: string }) => Promise<void>): Promise<number> {
    let after: string | null = null
    let changed = 0
    const query = since ? `updated_at:>='${since}'` : null
    for (let page = 0; page < 400; page++) {
      const { data }: { data: { orders: { pageInfo: PageInfo; nodes: ShopifyOrder[] } } } = await client.graphql('shopify.sync.orders', ORDERS_PAGE, { after, query })
      let newest: string | null = null
      for (const node of data.orders.nodes) {
        if ((await this.upsertOrder(businessId, storeId, node)) !== 'unchanged') changed++
        newest = node.updatedAt
      }
      if (newest) await save({ orders: newest })
      if (changed) await this.events.publish(businessId, 'orders.changed', ORDER_DEPENDENTS)
      if (!data.orders.pageInfo.hasNextPage) break
      after = data.orders.pageInfo.endCursor
    }
    return changed
  }

  private async syncProducts(businessId: string, storeId: string, client: ShopifyClient, since: string | undefined, save: (p: { products: string }) => Promise<void>): Promise<number> {
    let after: string | null = null
    let changed = 0
    const query = since ? `updated_at:>='${since}'` : null
    for (let page = 0; page < 400; page++) {
      const { data }: { data: { products: { pageInfo: PageInfo; nodes: ShopifyProduct[] } } } = await client.graphql('shopify.sync.products', PRODUCTS_PAGE, { after, query })
      let newest: string | null = null
      for (const node of data.products.nodes) {
        await this.upsertProduct(businessId, storeId, node)
        changed++
        newest = node.updatedAt
      }
      if (newest && (!since || newest > since)) await save({ products: newest })
      if (!data.products.pageInfo.hasNextPage) break
      after = data.products.pageInfo.endCursor
    }
    if (changed) await this.events.publish(businessId, 'products.changed', PRODUCT_DEPENDENTS)
    return changed
  }

  /**
   * Inserts or updates one order. Safe to call any number of times with the same data: the unique
   * (storeId, shopifyId) prevents duplicates, and an older copy (a late webhook) never overwrites a
   * newer one.
   */
  async upsertOrder(businessId: string, storeId: string, node: ShopifyOrder): Promise<'created' | 'updated' | 'unchanged'> {
    for (let attempt = 0; ; attempt++) {
      try {
        const events: NewEvent[] = []
        const result = await this.db.$transaction(async (tx) => {
          const r = await this.writeOrder(tx, businessId, storeId, node, events)
          await this.automationEvents.emit(businessId, events, tx)
          return r
        })
        if (events.length) await this.automationEvents.kick(businessId)
        return result
      } catch (e) {
        // Two deliveries of a new order raced; the loser re-reads and updates instead.
        if (isUniqueViolation(e) && attempt < 2) continue
        throw e
      }
    }
  }

  private async writeOrder(tx: Prisma.TransactionClient, businessId: string, storeId: string, node: ShopifyOrder, out: NewEvent[]): Promise<'created' | 'updated' | 'unchanged'> {
    const f = orderFields(node)
    const shopifyId = node.legacyResourceId
    const existing = await tx.order.findUnique({
      where: { storeId_shopifyId: { storeId, shopifyId } },
      select: { id: true, shopifyUpdatedAt: true, confirmation: true, fulfillment: true, cancelledAt: true, financialStatus: true, tax: true, items: { select: { variantId: true, title: true, unitCost: true } } }
    })
    if (existing?.shopifyUpdatedAt) {
      const age = existing.shopifyUpdatedAt.getTime() - f.shopifyUpdatedAt.getTime()
      // The same version is read again only to fill in details an earlier NEXORA didn't store.
      if (age > 0 || (age === 0 && (existing.tax !== null || f.tax === null))) return 'unchanged'
    }

    let customerId: string | null = null
    const c = node.customer
    if (c?.legacyResourceId) {
      const data = {
        name: (c.displayName || f.customerName || 'Customer').slice(0, 191),
        email: c.defaultEmailAddress?.emailAddress.slice(0, 191) ?? null,
        phone: f.phone
      }
      const customer = await tx.customer.upsert({ where: { storeId_shopifyId: { storeId, shopifyId: c.legacyResourceId } }, create: { businessId, storeId, shopifyId: c.legacyResourceId, ...data }, update: data })
      customerId = customer.id
    }

    const variantIds = node.lineItems.nodes.map((i) => i.variant?.legacyResourceId).filter((v): v is string => !!v)
    const variants = variantIds.length ? await tx.variant.findMany({ where: { shopifyId: { in: variantIds }, product: { storeId } }, select: { id: true, shopifyId: true, unitCost: true } }) : []
    const byShopifyId = new Map(variants.map((v) => [v.shopifyId, v]))
    // Cost is captured when the order first arrives; later cost edits don't rewrite history.
    const previousCost = new Map((existing?.items ?? []).map((i) => [`${i.variantId}|${i.title}`, i.unitCost]))
    const items = node.lineItems.nodes.map((i) => {
      const v = i.variant?.legacyResourceId ? byShopifyId.get(i.variant.legacyResourceId) : undefined
      const key = `${v?.id ?? null}|${i.title.slice(0, 255)}`
      return {
        variantId: v?.id ?? null,
        title: i.title.slice(0, 255),
        variantTitle: i.variantTitle?.slice(0, 255) ?? null,
        sku: i.sku?.slice(0, 100) ?? null,
        quantity: i.quantity,
        currentQuantity: i.currentQuantity ?? null,
        unitPrice: Number(i.originalUnitPriceSet?.shopMoney.amount ?? 0).toFixed(2),
        unitCost: previousCost.has(key) ? previousCost.get(key)! : (v?.unitCost ?? null)
      }
    })
    const fulfillments = node.fulfillments
      .filter((x) => x.status !== 'CANCELLED')
      .map((x) => {
        const t = x.trackingInfo[0]
        return {
          status: shipmentStage(x.displayStatus),
          carrier: t?.company?.slice(0, 64) ?? null,
          trackingNumber: t?.number?.slice(0, 100) ?? null,
          trackingUrl: t?.url?.slice(0, 500) ?? null
        }
      })

    const { shippingAddress, ...columns } = f
    const confirmation = f.cancelledAt ? 'cancelled' : undefined
    const events: { kind: string; text: string }[] = []
    let orderId: string
    if (!existing) {
      const created = await tx.order.create({
        data: { businessId, storeId, shopifyId, customerId, ...columns, ...(confirmation ? { confirmation } : {}), shippingAddress: shippingAddress as unknown as Prisma.InputJsonValue }
      })
      orderId = created.id
      events.push({ kind: 'created', text: `Order ${f.number} received from Shopify` })
      if (f.cancelledAt) events.push({ kind: 'status', text: 'Cancelled in Shopify' })
      await tx.activityLog.create({ data: { businessId, kind: 'order', title: `New order ${f.number}`, detail: f.customerName || null, amount: f.total, tone: 'neutral', href: `/orders/?id=${created.id}` } })
    } else {
      orderId = existing.id
      await tx.order.update({ where: { id: orderId }, data: { customerId, ...columns, ...(confirmation ? { confirmation } : {}), shippingAddress: shippingAddress as unknown as Prisma.InputJsonValue } })
      await tx.orderItem.deleteMany({ where: { orderId } })
      await tx.fulfillment.deleteMany({ where: { orderId } })
      if (f.cancelledAt && !existing.cancelledAt) events.push({ kind: 'status', text: 'Cancelled in Shopify' })
      if (f.fulfillment !== existing.fulfillment) events.push({ kind: 'fulfillment', text: FULFILLMENT_TEXT[f.fulfillment] })
    }
    if (items.length) await tx.orderItem.createMany({ data: items.map((i) => ({ orderId, ...i })) })
    if (fulfillments.length) await tx.fulfillment.createMany({ data: fulfillments.map((x) => ({ orderId, ...x })) })
    if (events.length) await tx.orderEvent.createMany({ data: events.map((e) => ({ orderId, ...e })) })
    out.push(...orderAutomationEvents(orderId, existing, f))
    return existing ? 'updated' : 'created'
  }

  async upsertProduct(businessId: string, storeId: string, node: ShopifyProduct): Promise<void> {
    const drops: NewEvent[] = []
    await this.db.$transaction(async (tx) => {
      const before = new Map(
        (await tx.variant.findMany({ where: { product: { storeId, shopifyId: node.legacyResourceId } }, select: { id: true, shopifyId: true, available: true } })).map((v) => [v.shopifyId, v])
      )
      const data = {
        title: node.title.slice(0, 255),
        status: node.status.toLowerCase().slice(0, 16),
        imageUrl: node.featuredMedia?.preview?.image?.url?.slice(0, 500) ?? null,
        handle: node.handle?.slice(0, 255) ?? null,
        url: node.onlineStoreUrl?.slice(0, 500) ?? null,
        description: node.description?.trim().slice(0, 5000) || null,
        productType: (node.productType ?? '').slice(0, 100),
        shopifyUpdatedAt: new Date(node.updatedAt)
      }
      let product
      try {
        product = await tx.product.upsert({ where: { storeId_shopifyId: { storeId, shopifyId: node.legacyResourceId } }, create: { businessId, storeId, shopifyId: node.legacyResourceId, ...data }, update: data })
      } catch (e) {
        if (!isUniqueViolation(e)) throw e
        product = await tx.product.update({ where: { storeId_shopifyId: { storeId, shopifyId: node.legacyResourceId } }, data })
      }
      const seen: string[] = []
      for (const v of node.variants.nodes) {
        seen.push(v.legacyResourceId)
        const vd = {
          title: v.title.slice(0, 255),
          sku: v.sku?.slice(0, 100) || null,
          price: Number(v.price ?? 0).toFixed(2),
          unitCost: v.inventoryItem?.unitCost ? Number(v.inventoryItem.unitCost.amount).toFixed(2) : null,
          available: v.inventoryQuantity ?? null,
          inventoryItemId: v.inventoryItem?.legacyResourceId ?? legacyId(v.inventoryItem?.id) ?? null
        }
        const saved = await tx.variant.upsert({ where: { productId_shopifyId: { productId: product.id, shopifyId: v.legacyResourceId } }, create: { productId: product.id, shopifyId: v.legacyResourceId, ...vd }, update: vd })
        const was = before.get(v.legacyResourceId)?.available
        if (was != null && vd.available != null) drops.push(...stockEvents(saved.id, was, vd.available))
      }
      // The page holds up to 50 variants; only then is the list complete enough to remove old ones.
      if (node.variants.nodes.length < 50) await tx.variant.deleteMany({ where: { productId: product.id, shopifyId: { notIn: seen } } })
      await this.automationEvents.emit(businessId, drops, tx)
    })
    if (drops.length) await this.automationEvents.kick(businessId)
  }

  private async patchMeta(businessId: string, patch: Partial<ShopifyMeta>): Promise<void> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'shopify' } }, select: { meta: true } })
    await this.db.integration.update({ where: { businessId_kind: { businessId, kind: 'shopify' } }, data: { meta: { ...((row?.meta ?? {}) as object), ...patch } as Prisma.InputJsonValue } })
  }

  /* -------------------------------------------------------------- webhooks ---- */

  /**
   * Applies one stored webhook. Orders and products are re-read from Shopify by id, so the result
   * is always Shopify's current state (late or repeated deliveries can't roll anything back).
   */
  async applyWebhook(businessId: string, topic: string, payload: Record<string, unknown>): Promise<'processed' | 'ignored'> {
    const creds = await this.credentialsFor(businessId)
    if (topic === 'app/uninstalled') {
      await this.credentials.clearIssued(businessId, 'shopify')
      await this.db.integration.update({
        where: { businessId_kind: { businessId, kind: 'shopify' } },
        data: { status: 'error', lastError: 'The NEXORA app was removed from your Shopify store. Install it again, then check the connection.' }
      })
      await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      return 'processed'
    }
    if (creds.status !== 'connected' || !creds.enabled) return 'ignored'
    const store = await this.store(businessId, creds.storeDomain)
    const client = this.client(businessId, creds)

    if (topic.startsWith('orders/')) {
      if (!(await automationActive(this.db, businessId, 'orders.sync'))) return 'ignored'
      const id = gidOf(payload, 'Order')
      if (!id) return 'ignored'
      const { data } = await client.graphql<{ order: ShopifyOrder | null }>('shopify.webhook.order', ORDER_BY_ID, { id })
      if (!data.order) return 'ignored'
      if ((await this.upsertOrder(businessId, store.id, data.order)) !== 'unchanged') await this.events.publish(businessId, 'orders.changed', ORDER_DEPENDENTS)
      return 'processed'
    }
    if (topic === 'products/update') {
      const id = gidOf(payload, 'Product')
      if (!id) return 'ignored'
      const { data } = await client.graphql<{ product: ShopifyProduct | null }>('shopify.webhook.product', PRODUCT_BY_ID, { id })
      if (!data.product) return 'ignored'
      await this.upsertProduct(businessId, store.id, data.product)
      await this.events.publish(businessId, 'products.changed', PRODUCT_DEPENDENTS)
      return 'processed'
    }
    if (topic === 'inventory_levels/update') {
      const itemId = payload.inventory_item_id != null ? String(payload.inventory_item_id) : null
      if (!itemId || !/^\d+$/.test(itemId)) return 'ignored'
      const { data } = await client.graphql<{ inventoryItem: { variants: { nodes: { legacyResourceId: string; inventoryQuantity: number | null; product: { legacyResourceId: string } }[] } } | null }>(
        'shopify.webhook.inventory',
        INVENTORY_ITEM,
        { id: `gid://shopify/InventoryItem/${itemId}` }
      )
      for (const v of data.inventoryItem?.variants.nodes ?? []) {
        const where = { shopifyId: v.legacyResourceId, product: { storeId: store.id, shopifyId: v.product.legacyResourceId } }
        const drops: NewEvent[] = []
        await this.db.$transaction(async (tx) => {
          const before = await tx.variant.findFirst({ where, select: { id: true, available: true } })
          await tx.variant.updateMany({ where, data: { available: v.inventoryQuantity, inventoryItemId: itemId } })
          if (before?.available != null && v.inventoryQuantity != null) drops.push(...stockEvents(before.id, before.available, v.inventoryQuantity))
          await this.automationEvents.emit(businessId, drops, tx)
        })
        if (drops.length) await this.automationEvents.kick(businessId)
      }
      await this.events.publish(businessId, 'products.changed', PRODUCT_DEPENDENTS)
      return 'processed'
    }
    return 'ignored'
  }

  /** Which business a webhook belongs to, by the shop domain Shopify sends, and its signing secret. */
  async webhookTarget(shopDomain: string): Promise<{ businessId: string; secret: string | null } | null> {
    const store = await this.db.store.findFirst({ where: { domain: shopDomain.toLowerCase() }, select: { businessId: true } })
    if (!store) return null
    const secrets = await this.credentials.reveal(store.businessId, 'shopify')
    return { businessId: store.businessId, secret: secrets.clientSecret ?? null }
  }

  /** For order actions (cancel, address change): a ready client and the store row. */
  async forActions(businessId: string): Promise<{ client: ShopifyClient; storeId: string }> {
    const creds = await this.credentialsFor(businessId)
    if (creds.status !== 'connected' || !creds.enabled) throw new ProviderError('auth', 'Shopify isn’t connected, so NEXORA can’t change this order there.')
    const store = await this.store(businessId, creds.storeDomain)
    return { client: this.client(businessId, creds), storeId: store.id }
  }
}

/** Only changes that happened recently start automations: importing old orders never messages anyone. */
export const EVENT_FRESH_MS = 24 * 3_600_000
const SHIPPED_STAGES = new Set<FulfillmentStatus>(['fulfilled', 'in_transit'])

/**
 * Automation events for one written order: a new order, a payment, a cancellation, a shipment, a
 * delivery. Each has a fixed dedupe key per order, so it starts automations once at most.
 */
export function orderAutomationEvents(
  orderId: string,
  before: { fulfillment: FulfillmentStatus; cancelledAt: Date | null; financialStatus: string } | null,
  f: { placedAt: Date; shopifyUpdatedAt: Date; cancelledAt: Date | null; fulfillment: FulfillmentStatus; financialStatus: string; isTest: boolean },
  now = Date.now()
): NewEvent[] {
  const recent = (d: Date | null) => !!d && now - d.getTime() <= EVENT_FRESH_MS
  // A change on an order NEXORA already had is fresh if Shopify made it recently; a first import only for new orders.
  const fresh = before ? recent(f.shopifyUpdatedAt) : recent(f.placedAt)
  if (!fresh) return []
  const at = f.shopifyUpdatedAt
  const out: NewEvent[] = []
  const add = (type: NewEvent['type']) => out.push({ type, subjectId: orderId, dedupeKey: `${type}:${orderId}`, occurredAt: at })
  if (!before && !f.cancelledAt) add('order.created')
  if (f.financialStatus === 'PAID' && before?.financialStatus !== 'PAID') add('order.paid')
  if (f.cancelledAt && !before?.cancelledAt && recent(f.cancelledAt)) add('order.cancelled')
  if (SHIPPED_STAGES.has(f.fulfillment) && !(before && (SHIPPED_STAGES.has(before.fulfillment) || before.fulfillment === 'delivered'))) add('order.shipped')
  if (f.fulfillment === 'delivered' && before?.fulfillment !== 'delivered') add('order.delivered')
  return out
}

/** A stock drop to 100 units or fewer: one event per variant, level and day. */
export function stockEvents(variantId: string, was: number, now: number): NewEvent[] {
  if (now >= was || now > 100) return []
  return [{ type: 'stock.low', subjectId: variantId, dedupeKey: `stock.low:${variantId}:${now}:${new Date().toISOString().slice(0, 10)}`, payload: { was, now } }]
}

const FULFILLMENT_TEXT: Record<FulfillmentStatus, string> = {
  unfulfilled: 'Marked as not fulfilled in Shopify',
  label_created: 'Shipping label created',
  fulfilled: 'Fulfilled in Shopify',
  in_transit: 'On its way',
  delivered: 'Delivered',
  returned: 'Returned'
}

/** A shipment's stage; a shipment Shopify reports without a recognised stage counts as fulfilled. */
function shipmentStage(displayStatus: string | null) {
  return fulfillmentStage(displayStatus) ?? 'fulfilled'
}

function gidOf(payload: Record<string, unknown>, type: string): string | null {
  const gid = payload.admin_graphql_api_id
  if (typeof gid === 'string' && gid.startsWith(`gid://shopify/${type}/`)) return gid
  const id = payload.id
  // Large ids arrive as strings (parseJsonKeepingIds); a plain number is only trusted while exact.
  return (typeof id === 'number' && Number.isSafeInteger(id)) || (typeof id === 'string' && /^\d+$/.test(id)) ? `gid://shopify/${type}/${id}` : null
}
