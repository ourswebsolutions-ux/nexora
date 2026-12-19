import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { Address, Order, OrderCounts, OrderFlag, OrderListItem, OrderTimelineEntry, OrdersQuery, Paged, Product } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import type { AuthContext } from '../auth/sessions.service'
import { conflict, invalid, notFound, providerFailure } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { ProviderError } from '../integrations/provider-http'
import { normalizePhone, splitName, type StoredAddress } from '../integrations/shopify/shopify.mapper'
import { ORDER_BY_ID, ORDER_CANCEL, ORDER_CANCELLED_AT, ORDER_UPDATE, type ShopifyOrder } from '../integrations/shopify/shopify.queries'
import { ORDER_DEPENDENTS, ShopifyService } from '../integrations/shopify/shopify.service'

const listInclude = { customer: { select: { name: true, email: true, phone: true, _count: { select: { orders: true } } } } } satisfies Prisma.OrderInclude
type ListRow = Prisma.OrderGetPayload<{ include: typeof listInclude }>

const TIMELINE_KINDS = new Set<OrderTimelineEntry['kind']>(['created', 'message', 'reply', 'status', 'note', 'fulfillment', 'error'])

const STAGE_LABEL: Record<string, string> = {
  unfulfilled: 'Not shipped yet',
  label_created: 'Label created',
  fulfilled: 'Shipped',
  in_transit: 'On its way',
  delivered: 'Delivered',
  returned: 'Returned'
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Orders as synced from Shopify. Reads come from NEXORA's database; changes that belong to Shopify
 * (cancel, shipping address) are made in Shopify first and only reported done once Shopify confirms.
 */
@Injectable()
export class OrdersService {
  /** How long a cancellation is awaited before answering (Shopify cancels in the background). */
  cancelWaitMs = 12_000

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ShopifyService) private readonly shopify: ShopifyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  private where(businessId: string, q: Pick<OrdersQuery, 'status' | 'search'>): Prisma.OrderWhereInput {
    const where: Prisma.OrderWhereInput = { businessId }
    if (q.status === 'flagged') where.OR = [{ isDuplicate: true }, { isSuspicious: true }, { addressChanged: true }]
    else if (q.status !== 'all') where.confirmation = q.status
    const s = q.search.trim()
    if (s) {
      const digits = s.replace(/[^\d]/g, '')
      where.AND = [
        {
          OR: [
            { number: { contains: s } },
            { customerName: { contains: s } },
            { email: { contains: s } },
            ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : [])
          ]
        }
      ]
    }
    return where
  }

  async list(businessId: string, q: OrdersQuery): Promise<Paged<OrderListItem>> {
    const where = this.where(businessId, q)
    const [rows, total] = await Promise.all([
      this.db.order.findMany({ where, include: listInclude, orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.db.order.count({ where })
    ])
    return { items: rows.map(toListItem), total, page: q.page, pageSize: q.pageSize }
  }

  async counts(businessId: string): Promise<OrderCounts> {
    const [byStatus, all, flagged] = await Promise.all([
      this.db.order.groupBy({ by: ['confirmation'], where: { businessId }, _count: { _all: true } }),
      this.db.order.count({ where: { businessId } }),
      this.db.order.count({ where: { businessId, OR: [{ isDuplicate: true }, { isSuspicious: true }, { addressChanged: true }] } })
    ])
    const counts: OrderCounts = { all, flagged, pending: 0, awaiting_reply: 0, confirmed: 0, cancelled: 0, no_response: 0 }
    for (const r of byStatus) counts[r.confirmation] = r._count._all
    return counts
  }

  async get(businessId: string, id: string): Promise<Order> {
    const row = await this.db.order.findFirst({
      where: { id, businessId },
      include: {
        ...listInclude,
        items: { orderBy: { id: 'asc' } },
        fulfillments: { orderBy: { updatedAt: 'desc' } },
        events: { orderBy: { at: 'asc' } },
        conversations: { select: { id: true }, orderBy: { createdAt: 'desc' }, take: 1 }
      }
    })
    if (!row) throw notFound('order')
    const a = row.shippingAddress as unknown as Partial<StoredAddress>
    const tracked = row.fulfillments.find((f) => f.trackingNumber)
    return {
      ...toListItem(row),
      items: row.items.map((i) => ({ title: i.title, variant: i.variantTitle && i.variantTitle !== 'Default Title' ? i.variantTitle : null, quantity: i.quantity, price: Number(i.unitPrice) })),
      subtotal: Number(row.subtotal),
      shipping: Number(row.shipping),
      shippingAddress: {
        name: a.name ?? '',
        address1: a.address1 ?? '',
        address2: a.address2 ?? '',
        city: a.city ?? '',
        province: a.province ?? '',
        zip: a.zip ?? '',
        country: a.country ?? '',
        phone: a.phone ?? ''
      },
      tracking: tracked ? { company: tracked.carrier ?? '', number: tracked.trackingNumber ?? '', url: tracked.trackingUrl, status: STAGE_LABEL[tracked.status] ?? tracked.status } : null,
      timeline: row.events.map((e) => ({ at: e.at.toISOString(), kind: TIMELINE_KINDS.has(e.kind as OrderTimelineEntry['kind']) ? (e.kind as OrderTimelineEntry['kind']) : 'note', text: e.text })),
      conversationId: row.conversations[0]?.id ?? null
    }
  }

  /** The owner confirms an order by hand (e.g. after a phone call). Recorded in NEXORA only. */
  async confirm(ctx: AuthContext, id: string, req: Request): Promise<Order> {
    const order = await this.db.order.findFirst({ where: { id, businessId: ctx.businessId }, select: { id: true, confirmation: true, number: true } })
    if (!order) throw notFound('order')
    if (order.confirmation === 'cancelled') throw conflict('This order is cancelled, so it can’t be confirmed.')
    if (order.confirmation !== 'confirmed') {
      await this.db.$transaction(async (tx) => {
        await tx.order.update({ where: { id }, data: { confirmation: 'confirmed' } })
        await tx.orderEvent.create({ data: { orderId: id, kind: 'status', text: 'Confirmed by you' } })
        await this.audit.record({ action: 'order.confirmed', businessId: ctx.businessId, userId: ctx.userId, target: order.number, req }, tx)
        await this.events.publish(ctx.businessId, 'orders.changed', ORDER_DEPENDENTS, tx)
      })
      this.events.wake()
    }
    return this.get(ctx.businessId, id)
  }

  /**
   * Cancels the order in Shopify (restocking items, without e-mailing the customer). Shopify cancels
   * in the background, so NEXORA waits briefly for Shopify to confirm; the order only shows as
   * cancelled once Shopify says it is. NEXORA never refunds a payment by itself.
   */
  async cancel(ctx: AuthContext, id: string, reason: string, req: Request): Promise<Order> {
    const confirmed = await this.cancelFor(ctx.businessId, id, reason, 'owner')
    await this.audit.record({ action: 'order.cancel_requested', businessId: ctx.businessId, userId: ctx.userId, target: await this.numberOf(id), meta: { confirmedByShopify: confirmed }, req })
    return this.get(ctx.businessId, id)
  }

  private async numberOf(id: string): Promise<string> {
    return (await this.db.order.findUniqueOrThrow({ where: { id }, select: { number: true } })).number
  }

  /**
   * The cancellation itself, for the owner or for a customer whose order may be cancelled on request
   * (the owner's choice in "Ask customers to confirm"). Returns whether Shopify confirmed it in time.
   */
  async cancelFor(businessId: string, id: string, reason: string, by: 'owner' | 'customer'): Promise<boolean> {
    const order = await this.db.order.findFirst({ where: { id, businessId } })
    if (!order) throw notFound('order')
    if (order.cancelledAt) throw conflict('This order is already cancelled.')
    const gid = `gid://shopify/Order/${order.shopifyId}`
    const { client, storeId } = await this.withShopify(() => this.shopify.forActions(businessId))

    const res = await this.withShopify(() =>
      client.graphql<{ orderCancel: { job: { id: string; done: boolean } | null; orderCancelUserErrors: { message: string }[] } }>(
        'shopify.order.cancel',
        ORDER_CANCEL,
        { orderId: gid, reason: 'CUSTOMER', restock: true, notifyCustomer: false, staffNote: reason.slice(0, 255) || null },
        { attempts: 1 }
      )
    )
    const errors = res.data.orderCancel.orderCancelUserErrors
    if (errors.length) throw invalid(`Shopify didn’t cancel the order: ${errors.map((e) => e.message).join(' ')}`)

    let confirmed = false
    for (const deadline = Date.now() + this.cancelWaitMs; Date.now() < deadline; ) {
      await sleep(1500)
      const check = await client.graphql<{ order: { cancelledAt: string | null } | null }>('shopify.order.cancel.status', ORDER_CANCELLED_AT, { id: gid }).catch(() => null)
      if (check?.data.order?.cancelledAt) {
        confirmed = true
        break
      }
    }
    await this.db.orderEvent.create({ data: { orderId: id, kind: 'note', text: by === 'customer' ? 'Cancelled because the customer asked for it' : reason ? `Cancellation requested by you: ${reason}`.slice(0, 500) : 'Cancellation requested by you' } })
    if (confirmed) {
      await this.refresh(businessId, storeId, gid)
      if (/PAID|PARTIALLY_PAID/.test(order.financialStatus))
        await this.db.orderEvent.create({ data: { orderId: id, kind: 'note', text: 'The payment was not refunded by NEXORA. Refund it in Shopify if needed.' } })
    }
    if (by === 'customer') await this.audit.record({ action: 'order.cancel_requested', businessId, userId: null, target: order.number, meta: { confirmedByShopify: confirmed, by } })
    await this.events.publish(businessId, 'orders.changed', ORDER_DEPENDENTS)
    return confirmed
  }

  /** Changes the shipping address in Shopify, then shows Shopify's saved version. */
  async updateAddress(ctx: AuthContext, id: string, address: Address, req: Request): Promise<Order> {
    await this.changeAddressFor(ctx.businessId, id, address, 'owner', { userId: ctx.userId, req })
    return this.get(ctx.businessId, id)
  }

  async changeAddressFor(businessId: string, id: string, address: Address, by: 'owner' | 'customer', who: { userId: string | null; req?: Request } = { userId: null }): Promise<void> {
    const order = await this.db.order.findFirst({ where: { id, businessId } })
    if (!order) throw notFound('order')
    if (order.cancelledAt) throw conflict('This order is cancelled, so its address can’t change.')
    const stored = order.shippingAddress as unknown as Partial<StoredAddress>

    const fieldErrors: Record<string, string> = {}
    const country = address.country.trim()
    let countryCode: string | undefined
    if (stored.countryCode && (country.toLowerCase() === (stored.country ?? '').toLowerCase() || country.toUpperCase() === stored.countryCode)) countryCode = stored.countryCode
    else if (/^[A-Za-z]{2}$/.test(country)) countryCode = country.toUpperCase()
    else fieldErrors.country = 'Use the two-letter country code, like GB or US'
    const province = address.province.trim()
    let provinceCode: string | undefined
    if (province) {
      if (stored.provinceCode && (province.toLowerCase() === (stored.province ?? '').toLowerCase() || province.toUpperCase() === stored.provinceCode)) provinceCode = stored.provinceCode
      else if (/^[A-Za-z0-9]{1,3}$/.test(province)) provinceCode = province.toUpperCase()
      else fieldErrors.province = 'Use the short state or province code, like CA'
    }
    const phone = address.phone.trim() ? normalizePhone(address.phone) : null
    if (address.phone.trim() && !(phone && /^\+\d{6,15}$/.test(phone))) fieldErrors.phone = 'Use the international format, like +447700900123'
    if (Object.keys(fieldErrors).length) throw invalid('Some details need changing before Shopify will accept them.', fieldErrors)

    const gid = `gid://shopify/Order/${order.shopifyId}`
    const { client, storeId } = await this.withShopify(() => this.shopify.forActions(businessId))
    const shippingAddress = {
      ...splitName(address.name),
      address1: address.address1,
      address2: address.address2 || null,
      city: address.city,
      zip: address.zip || null,
      countryCode,
      ...(provinceCode ? { provinceCode } : {}),
      ...(phone ? { phone } : {})
    }
    const res = await this.withShopify(() =>
      client.graphql<{ orderUpdate: { order: ShopifyOrder | null; userErrors: { field: string[] | null; message: string }[] } }>('shopify.order.update', ORDER_UPDATE, { input: { id: gid, shippingAddress } }, { attempts: 1 })
    )
    const { order: updated, userErrors } = res.data.orderUpdate
    if (userErrors.length || !updated) {
      const fe: Record<string, string> = {}
      for (const u of userErrors) {
        const f = u.field?.at(-1)
        const key = f === 'countryCode' ? 'country' : f === 'provinceCode' ? 'province' : f === 'firstName' || f === 'lastName' ? 'name' : f
        if (key && key in address) fe[key] = u.message
      }
      throw invalid(`Shopify didn’t accept the address: ${userErrors.map((u) => u.message).join(' ') || 'no details given'}`, fe)
    }
    await this.shopify.upsertOrder(businessId, storeId, updated)
    await this.db.$transaction(async (tx) => {
      await tx.order.update({ where: { id }, data: { addressChanged: true } })
      await tx.orderEvent.create({ data: { orderId: id, kind: 'note', text: by === 'customer' ? 'Shipping address changed in Shopify as the customer asked' : 'Shipping address changed by you in Shopify' } })
      await this.audit.record({ action: 'order.address_updated', businessId, userId: who.userId, target: order.number, ...(by === 'customer' ? { meta: { by } } : {}), req: who.req }, tx)
      await this.events.publish(businessId, 'orders.changed', ORDER_DEPENDENTS, tx)
    })
    this.events.wake()
  }

  private async refresh(businessId: string, storeId: string, gid: string): Promise<void> {
    const { client } = await this.shopify.forActions(businessId)
    const { data } = await client.graphql<{ order: ShopifyOrder | null }>('shopify.webhook.order', ORDER_BY_ID, { id: gid })
    if (data.order) await this.shopify.upsertOrder(businessId, storeId, data.order)
  }

  private async withShopify<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof ProviderError) throw providerFailure(e.userMessage, e.retryable ? 30 : undefined)
      throw e
    }
  }

  /** Products for the ad builder: active products with price and total stock. */
  async products(businessId: string): Promise<Product[]> {
    const rows = await this.db.product.findMany({ where: { businessId, status: 'active' }, include: { variants: { select: { price: true, available: true } } }, orderBy: { title: 'asc' }, take: 500 })
    return rows.map((p) => {
      const stock = p.variants.map((v) => v.available).filter((n): n is number => n !== null)
      return {
        id: p.id,
        title: p.title,
        price: p.variants.length ? Math.min(...p.variants.map((v) => Number(v.price))) : 0,
        available: stock.length ? stock.reduce((a, b) => a + b, 0) : null,
        imageColor: null,
        imageUrl: p.imageUrl
      }
    })
  }
}

function toListItem(row: ListRow): OrderListItem {
  const flags: OrderFlag[] = []
  if (row.isDuplicate) flags.push('duplicate')
  if (row.isSuspicious) flags.push('suspicious')
  if (row.addressChanged) flags.push('address_changed')
  if (row.customer && row.customer._count.orders === 1) flags.push('first_order')
  return {
    id: row.id,
    number: row.number,
    createdAt: row.placedAt.toISOString(),
    customer: { name: row.customerName || row.customer?.name || 'Customer', phone: row.phone ?? row.customer?.phone ?? null, email: row.email ?? row.customer?.email ?? null },
    total: Number(row.total),
    itemsCount: row.itemsCount,
    paymentMethod: row.paymentMethod === 'cod' ? 'cod' : 'prepaid',
    confirmation: row.confirmation,
    fulfillment: row.fulfillment === 'label_created' ? 'unfulfilled' : row.fulfillment,
    risk: row.risk,
    flags
  }
}
