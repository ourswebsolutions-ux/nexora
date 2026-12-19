import { Inject, Injectable } from '@nestjs/common'
import { Prisma } from '@nexora/db'
import { INTEGRATIONS, LIVE_INTEGRATIONS, integrationDef, ModelId, type EndpointId, type Integration, type IntegrationActivity, type IntegrationChoice, type IntegrationKind, type TestResult } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import type { AuthContext } from '../auth/sessions.service'
import type { In } from '../core/contract'
import type { Logger } from 'pino'
import { conflict, invalid, notAvailable, providerFailure } from '../core/errors'
import { LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue'
import { MetaSyncJob, ShopifySyncJob } from '../queue/jobs'
import { SettingsService } from '../settings/settings.service'
import { CredentialsService } from './credentials.service'
import { MetaAdsService } from './meta/meta-ads.service'
import { AiService } from '../ai/ai.service'
import { isMetaChannel, MetaMessagingService, type MetaChannelMeta } from '../messaging/channels/meta-messaging.service'
import { WhatsAppAccountsService } from '../messaging/channels/whatsapp-accounts.service'
import { ProviderError } from './provider-http'
import { ShopifyService, type ShopifyMeta } from './shopify/shopify.service'

/** Integrations NEXORA can check with the provider today. The rest stay "saved · not checked". */
const CHECKABLE = LIVE_INTEGRATIONS

/** Every screen that depends on which integrations are connected. */
export const INTEGRATION_DEPENDENTS: EndpointId[] = ['integrations.list', 'automations.list', 'whatsapp.routing', 'ai.settings', 'ai.providers', 'whatsapp.accounts', 'notifications.settings']

const MAX_SECRET = 4096
const MAX_TEXT = 191
const SHOPIFY_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/
const META_ID = /^\d{5,25}$/

type Row = Prisma.IntegrationGetPayload<{ include: { credentials: { select: { name: true; hint: true; updatedAt: true } } } }>

/**
 * Integration configuration per business. Saved keys are "unverified" until NEXORA checks them with
 * the provider; only a successful check marks an integration connected. Providers are added one by
 * one in Phase 3 (CHECKABLE).
 */
@Injectable()
export class IntegrationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(ShopifyService) private readonly shopify: ShopifyService,
    @Inject(MetaAdsService) private readonly metaAds: MetaAdsService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(MetaMessagingService) private readonly metaMessaging: MetaMessagingService,
    @Inject(WhatsAppAccountsService) private readonly phones: WhatsAppAccountsService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  private rows(businessId: string): Promise<Row[]> {
    return this.db.integration.findMany({ where: { businessId }, include: { credentials: { select: { name: true, hint: true, updatedAt: true } } } })
  }

  async list(businessId: string): Promise<Integration[]> {
    const byKind = new Map((await this.rows(businessId)).map((r) => [r.kind, r]))
    return INTEGRATIONS.map((def) => this.toApi(def.kind, byKind.get(def.kind)))
  }

  async get(businessId: string, kind: IntegrationKind): Promise<Integration> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } }, include: { credentials: { select: { name: true, hint: true, updatedAt: true } } } })
    return this.toApi(kind, row ?? undefined)
  }

  private toApi(kind: IntegrationKind, row: Row | undefined): Integration {
    const out = toApi(kind, row)
    if (!row || row.status === 'disconnected' || !isMetaChannel(kind)) return out
    return { ...out, webhookUrl: this.metaMessaging.webhookUrl(), webhookVerifyToken: ((row.meta ?? {}) as MetaChannelMeta).verifyToken ?? null }
  }

  /** Connected = checked with the provider and switched on. Never true for unverified keys. */
  async connectedSet(businessId: string, tx?: Prisma.TransactionClient): Promise<Set<IntegrationKind>> {
    const rows = await (tx ?? this.db).integration.findMany({ where: { businessId, status: 'connected', enabled: true }, select: { kind: true } })
    return new Set(rows.map((r) => r.kind as IntegrationKind))
  }

  async connect(ctx: AuthContext, input: In<'integrations.connect'>, req: Request): Promise<Integration> {
    const def = integrationDef(input.kind)
    if (def.connect === 'qr') throw conflict('Link this WhatsApp number by scanning its QR code.')
    const existing = await this.db.integration.findUnique({ where: { businessId_kind: { businessId: ctx.businessId, kind: def.kind } }, include: { credentials: { select: { name: true } } } })
    const stored = new Set(existing?.credentials.map((c) => c.name) ?? [])
    const storedSettings = (existing?.settings ?? {}) as Record<string, string>

    const fieldErrors: Record<string, string> = {}
    const secrets: Record<string, string> = {}
    const texts: Record<string, string> = {}
    for (const f of def.fields) {
      const v = (f.type === 'secret' ? input.credentials[f.key] : (input.settings[f.key] ?? input.credentials[f.key]))?.trim() ?? ''
      if (f.type === 'secret') {
        if (v.length > MAX_SECRET) fieldErrors[f.key] = 'This is too long to be a valid key'
        else if (v) secrets[f.key] = v
        else if (f.required && !stored.has(f.key)) fieldErrors[f.key] = 'Required'
      } else {
        if (v.length > MAX_TEXT) fieldErrors[f.key] = 'This is too long'
        else if (v) texts[f.key] = v
        else if (f.required && !storedSettings[f.key]) fieldErrors[f.key] = 'Required'
      }
    }
    const choices: Record<string, string> = {}
    for (const s of def.settings ?? []) {
      const v = input.settings[s.key] ?? storedSettings[s.key] ?? s.default
      if (s.open ? !ModelId.safeParse(v).success : !s.options.includes(v)) fieldErrors[s.key] = 'Choose one of the listed options'
      else choices[s.key] = v
    }
    if (def.kind === 'shopify') {
      const domain = (texts.storeDomain ?? storedSettings.storeDomain ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
      if (domain && !SHOPIFY_DOMAIN.test(domain)) fieldErrors.storeDomain = 'Use the address ending in .myshopify.com'
      else if (texts.storeDomain) texts.storeDomain = domain
    }
    if (def.kind === 'meta_ads') {
      if (texts.adAccountId) {
        const id = texts.adAccountId.replace(/^act_/, '')
        if (!META_ID.test(id)) fieldErrors.adAccountId = 'Use the ad account ID, e.g. act_1234567890'
        else texts.adAccountId = `act_${id}`
      }
      for (const k of ['pageId', 'instagramAccountId', 'appId', 'pixelId'] as const) if (texts[k] && !META_ID.test(texts[k])) fieldErrors[k] = 'Use the number only'
    }
    if (isMetaChannel(def.kind)) for (const k of ['phoneNumberId', 'businessAccountId', 'pageId', 'instagramAccountId'] as const) if (texts[k] && !META_ID.test(texts[k])) fieldErrors[k] = 'Use the number only'
    if (Object.keys(fieldErrors).length) throw invalid('Some details are missing or look wrong.', fieldErrors)

    const settings = { ...storedSettings, ...texts, ...choices }
    const replaced = Object.keys(secrets).filter((n) => stored.has(n))
    await this.db.$transaction(async (tx) => {
      const row = await tx.integration.upsert({
        where: { businessId_kind: { businessId: ctx.businessId, kind: def.kind } },
        create: { businessId: ctx.businessId, kind: def.kind, status: 'unverified', enabled: true, settings, account: accountLabel(settings) },
        update: { status: 'unverified', enabled: true, settings, account: accountLabel(settings), lastError: null, lastSyncAt: null }
      })
      // A token NEXORA was issued for the old details must not outlive them.
      await this.credentials.clearIssued(ctx.businessId, def.kind, tx)
      const saved = await this.credentials.store(tx, ctx.businessId, row.id, def.kind, secrets)
      await this.audit.record(
        {
          action: existing?.credentials.length ? 'credentials.updated' : 'credentials.saved',
          businessId: ctx.businessId,
          userId: ctx.userId,
          target: def.kind,
          meta: { saved, replaced, settingsChanged: Object.keys(texts).concat(Object.keys(choices)) },
          req
        },
        tx
      )
      await this.events.publish(ctx.businessId, 'integration.changed', INTEGRATION_DEPENDENTS, tx)
    })
    this.events.wake()
    // Check the new details with the provider straight away, where that's available.
    if (CHECKABLE.has(def.kind)) await this.runCheck(ctx.businessId, def.kind)
    return this.get(ctx.businessId, def.kind)
  }

  /** "Test connection": checks the saved details with the provider and records the result. */
  async test(ctx: AuthContext, kind: IntegrationKind, req: Request): Promise<TestResult> {
    const def = integrationDef(kind)
    if (!CHECKABLE.has(kind)) throw notAvailable(`Checking ${def.name} arrives in a coming update. Your details stay saved securely until then.`)
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId: ctx.businessId, kind } } })
    if (!row || row.status === 'disconnected') throw conflict(`Connect ${def.name} first.`)
    const result = await this.runCheck(ctx.businessId, kind)
    await this.audit.record({ action: 'integration.tested', businessId: ctx.businessId, userId: ctx.userId, target: kind, meta: { ok: result.ok }, req })
    return result
  }

  private async runCheck(businessId: string, kind: IntegrationKind): Promise<TestResult> {
    if (kind === 'openai' || kind === 'gemini' || kind === 'claude') return this.ai.check(businessId, kind)
    if (isMetaChannel(kind)) return this.metaMessaging.check(businessId, kind)
    if (kind === 'wa_baileys') {
      const on = await this.db.channel.findMany({ where: { businessId, kind, status: 'connected' }, select: { phone: true } })
      return on.length ? { ok: true, message: `WhatsApp is linked: ${on.map((c) => `+${c.phone}`).join(', ')}.` } : { ok: false, message: 'No linked number is connected right now. Open “Numbers” to reconnect it.' }
    }
    if (kind === 'meta_ads') {
      const r = await this.metaAds.check(businessId)
      if (r.ok) {
        try {
          await this.queue.enqueue(MetaSyncJob, [businessId, r.firstSync ? 'full' : 'recent'], { queue: 'meta', unique: true, timeoutMs: 15 * 60_000 })
        } catch (err) {
          this.log.warn({ err }, 'could not queue the Meta Ads sync')
        }
      }
      return { ok: r.ok, message: r.ok && r.firstSync ? `${r.message} Bringing in your campaigns and the last 90 days of results now.` : r.message }
    }
    if (kind !== 'shopify') return { ok: false, message: 'Not available yet.' }
    const r = await this.shopify.check(businessId)
    if (r.ok) {
      try {
        await this.queue.enqueue(ShopifySyncJob, [businessId, r.firstSync ? 'full' : 'recent'], { queue: 'shopify', unique: true, timeoutMs: 15 * 60_000 })
      } catch (err) {
        // The scheduled sync picks it up once the worker's queue is reachable.
        this.log.warn({ err }, 'could not queue the Shopify sync')
      }
    }
    return { ok: r.ok, message: r.ok && r.firstSync ? `${r.message} Importing your orders and products now.` : r.message }
  }

  /** Accounts the owner can pick from (Meta: ad account, Page, Instagram), as the provider reports them. */
  async choices(businessId: string, kind: IntegrationKind): Promise<IntegrationChoice[]> {
    if (kind !== 'meta_ads') return []
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } }, select: { status: true } })
    if (!row || row.status === 'disconnected') return []
    try {
      return await this.metaAds.choices(businessId)
    } catch (e) {
      if (e instanceof ProviderError) throw providerFailure(e.userMessage, e.retryable ? 30 : undefined)
      throw e
    }
  }

  /** Recent history of one integration, in plain language. */
  async activity(businessId: string, kind: IntegrationKind): Promise<IntegrationActivity[]> {
    const rows = await this.db.integrationLog.findMany({ where: { businessId, kind }, orderBy: { at: 'desc' }, take: 40 })
    return rows.map((r) => ({ at: r.at.toISOString(), ok: r.ok, text: activityText(r.action, r.ok, r.message) }))
  }

  async disconnect(ctx: AuthContext, kind: IntegrationKind, req: Request): Promise<Integration> {
    // Ask Shopify to stop sending events here before the keys are deleted (best effort).
    if (kind === 'shopify') await this.shopify.unregisterWebhooks(ctx.businessId)
    if (kind === 'wa_baileys') await this.phones.removeAll(ctx.businessId)
    await this.db.$transaction(async (tx) => {
      const row = await tx.integration.findUnique({ where: { businessId_kind: { businessId: ctx.businessId, kind } } })
      if (!row) return
      const removed = await this.credentials.removeAll(tx, row.id)
      // Synced orders and products stay: they are the business's records. Connection facts go.
      await tx.integration.update({ where: { id: row.id }, data: { status: 'disconnected', enabled: false, account: null, lastError: null, lastSyncAt: null, checkedAt: null, meta: Prisma.DbNull } })
      if (isMetaChannel(kind)) await this.metaMessaging.disconnected(ctx.businessId, kind, tx)
      // Nothing may keep pointing at a connection that is gone.
      const routing = await this.settings.get(ctx.businessId, 'whatsapp.routing', tx)
      if (routing.defaultProvider === kind || (routing.fallbackEnabled && (kind === 'wa_baileys' || kind === 'wa_cloud'))) {
        await this.settings.set(ctx.businessId, 'whatsapp.routing', { defaultProvider: routing.defaultProvider === kind ? null : routing.defaultProvider, fallbackEnabled: false }, tx)
      }
      const support = await this.settings.get(ctx.businessId, 'ai.support', tx)
      if (support.provider.primary === kind) await this.settings.set(ctx.businessId, 'ai.support', { ...support, provider: { ...support.provider, primary: null } }, tx)
      const automations = await tx.automationSetting.findMany({ where: { businessId: ctx.businessId } })
      for (const a of automations) {
        const config = a.config as Record<string, unknown>
        if (config.provider === kind) await tx.automationSetting.update({ where: { businessId_key: { businessId: ctx.businessId, key: a.key } }, data: { config: { ...config, provider: 'default' } as Prisma.InputJsonValue } })
      }
      await this.audit.record({ action: 'integration.disconnected', businessId: ctx.businessId, userId: ctx.userId, target: kind, meta: { credentialsDeleted: removed }, req }, tx)
      await this.events.publish(ctx.businessId, 'integration.changed', INTEGRATION_DEPENDENTS, tx)
    })
    this.events.wake()
    return this.get(ctx.businessId, kind)
  }

  async setEnabled(ctx: AuthContext, kind: IntegrationKind, enabled: boolean, req: Request): Promise<Integration> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId: ctx.businessId, kind } } })
    if (!row || row.status === 'disconnected') throw conflict(`Connect ${integrationDef(kind).name} first.`)
    if (row.enabled !== enabled) {
      await this.db.integration.update({ where: { id: row.id }, data: { enabled } })
      await this.audit.record({ action: enabled ? 'integration.enabled' : 'integration.disabled', businessId: ctx.businessId, userId: ctx.userId, target: kind, req })
      await this.events.publish(ctx.businessId, 'integration.changed', INTEGRATION_DEPENDENTS)
    }
    return this.get(ctx.businessId, kind)
  }
}

function accountLabel(s: Record<string, string>): string | null {
  return s.storeDomain ?? s.adAccountId ?? s.pageId ?? s.instagramAccountId ?? s.phoneNumberId ?? s.datasetId ?? s.model ?? null
}

function toApi(kind: IntegrationKind, row: Row | undefined): Integration {
  const def = integrationDef(kind)
  const meta = (row?.meta ?? {}) as ShopifyMeta
  const secretNames = def.fields.filter((f) => f.type === 'secret').map((f) => f.key)
  const allowedSettings = new Set([...def.fields.filter((f) => f.type === 'text').map((f) => f.key), ...(def.settings ?? []).map((s) => s.key)])
  const settings = Object.fromEntries(Object.entries((row?.settings ?? {}) as Record<string, unknown>).filter(([k, v]) => allowedSettings.has(k) && typeof v === 'string')) as Record<string, string>
  return {
    kind,
    status: row?.status ?? 'disconnected',
    enabled: row?.enabled ?? false,
    account: row?.account ?? null,
    lastSyncAt: row?.lastSyncAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
    credentials: CredentialsService.states(row?.credentials ?? [], secretNames),
    settings,
    webhookUrl: webhookUrl(kind, meta),
    webhookVerifyToken: null,
    checkedAt: row?.checkedAt?.toISOString() ?? null,
    permissions: (def.permissions ?? []).map((p) => ({ label: p.label, granted: meta.scopes ? hasScope(meta.scopes, p.scope) : null })),
    notes: row?.status === 'connected' || row?.status === 'error' ? (meta.notes ?? []) : []
  }
}

function hasScope(scopes: string[], scope: string): boolean {
  return scopes.includes(scope) || (scope.startsWith('read_') && scopes.includes(scope.replace('read_', 'write_')))
}

function webhookUrl(kind: IntegrationKind, meta: ShopifyMeta): string | null {
  if (kind === 'shopify') return meta.webhooks?.mode === 'webhooks' ? meta.webhooks.address : null
  return null
}

const ACTIVITY: Record<string, string> = {
  'shopify.check': 'Checked the connection with Shopify',
  'shopify.check.customer_data': 'Checked access to customer details',
  'shopify.connected': 'Connected',
  'shopify.token': 'Renewed NEXORA’s access to the store',
  'shopify.webhooks.list': 'Checked live-update settings',
  'shopify.webhooks.create': 'Set up a live update',
  'shopify.webhooks.delete': 'Removed an old live update',
  'shopify.sync.orders': 'Checking for order changes',
  'shopify.sync.products': 'Checking for product changes',
  'shopify.sync': 'Brought orders and products up to date',
  'shopify.webhook.order': 'Read an updated order',
  'shopify.webhook.product': 'Read an updated product',
  'shopify.webhook.inventory': 'Read updated stock',
  'shopify.order.cancel': 'Cancelled an order in Shopify',
  'shopify.order.cancel.status': 'Checked an order cancellation',
  'shopify.order.update': 'Updated an order in Shopify',
  'meta.check': 'Checked the connection with Meta',
  'meta.check.permissions': 'Checked the token’s permissions',
  'meta.check.token': 'Checked when the token expires',
  'meta.check.accounts': 'Listed the ad accounts',
  'meta.check.account': 'Checked the ad account',
  'meta.check.pages': 'Listed the Facebook Pages',
  'meta.check.page': 'Checked the Facebook Page',
  'meta.connected': 'Connected',
  'meta.choices.accounts': 'Listed the ad accounts',
  'meta.choices.pages': 'Listed the Facebook Pages',
  'meta.sync.account': 'Checked the ad account',
  'meta.sync.campaigns': 'Checking for campaign changes',
  'meta.sync.insights': 'Checking for new results',
  'meta.sync.reach': 'Read how many people the ads reached',
  'meta.sync': 'Brought campaigns and results up to date',
  'meta.campaign.read': 'Read a campaign back from Meta',
  'meta.campaign.status': 'Switched a campaign on or off',
  'meta.campaign.budget': 'Changed a campaign budget',
  'meta.campaign.rename': 'Renamed a campaign',
  'meta.media.image': 'Uploaded a photo to Meta',
  'meta.media.video': 'Uploaded a video to Meta',
  'meta.media.video_status': 'Checked a video upload',
  'meta.media.thumbnail': 'Read a video preview',
  'meta.create.campaign': 'Created a campaign',
  'meta.create.adset': 'Created an ad set',
  'meta.create.creative': 'Saved an ad design',
  'meta.create.ad': 'Created an ad',
  'meta.create.rollback': 'Removed a half-built campaign',
  'ai.request': 'Asked the AI',
  'ai.check': 'Checked the API key',
  'wa.check': 'Checked the WhatsApp number',
  'wa.check.permissions': 'Checked the token’s permissions',
  'wa.subscribe': 'Switched on incoming messages',
  'wa.send': 'Sent a message',
  'wa.connected': 'WhatsApp connected',
  'wa.closed': 'WhatsApp disconnected',
  'messenger.check': 'Checked the Facebook Page',
  'messenger.subscribe': 'Switched on incoming messages',
  'messenger.send': 'Sent a message',
  'messenger.profile': 'Read a customer’s name',
  'instagram.check': 'Checked the Instagram account',
  'instagram.subscribe': 'Switched on incoming messages',
  'instagram.send': 'Sent a message',
  'instagram.profile': 'Read a customer’s name',
  'webhook.received': 'Live update received',
  'webhook.processed': 'Live update applied',
  'webhook.failed': 'Live update failed',
  'webhook.rejected': 'Rejected an update with a wrong signature'
}

function activityText(action: string, ok: boolean, message: string): string {
  const base = ACTIVITY[action] ?? action
  if (action === 'shopify.connected' || action === 'meta.connected' || action.startsWith('webhook.')) return message || base
  return ok ? (message ? `${base} · ${message}` : base) : `${base} — ${message || 'failed'}`
}
