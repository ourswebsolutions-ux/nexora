import { openAsBlob } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import { integrationDef, type EndpointId, type IntegrationChoice } from '@nexora/shared'
import type { Logger } from 'pino'
import { AutomationEventsService, type NewEvent } from '../../automations/automation-events.service'
import { LOGGER, PrismaService } from '../../core/providers'
import { EventsService } from '../../events/events.service'
import { CredentialsService } from '../credentials.service'
import { IntegrationLogService, type LogEntry } from '../integration-log.service'
import { ProviderError, type FetchLike } from '../provider-http'
import { MetaClient, actId, fromMinor, toMinor } from './meta.client'

/** How often campaigns and results are refreshed from Meta. */
export const META_SYNC_MINUTES = 15

/** Screens that show Meta Ads data. */
export const ADS_DEPENDENTS: EndpointId[] = ['ads.overview', 'ads.campaigns', 'dashboard.summary']
const INTEGRATION_SCREENS: EndpointId[] = ['integrations.list', 'automations.list', 'whatsapp.routing', 'ai.settings', 'notifications.settings']

/** Non-secret facts about the Meta Ads connection (Integration.meta). */
export interface MetaAdsMeta {
  user?: { id: string; name: string }
  scopes?: string[]
  token?: { type: string | null; expiresAt: string | null; appMatches: boolean | null }
  account?: { id: string; name: string; currency: string; timezone: string; status: number }
  page?: { id: string; name: string } | null
  /** insightsSince: the first day NEXORA has ad results for. */
  cursors?: { insightsFullAt?: string; insightsSince?: string }
  lastSync?: { at: string; campaigns: number; insightRows: number }
  notes?: { tone: 'info' | 'warning'; text: string }[]
}

interface MetaCreds {
  accessToken: string
  appId?: string
  appSecret?: string
  adAccountId?: string
  pageId?: string
  instagramAccountId?: string
  pixelId?: string
  status: string
  enabled: boolean
  meta: MetaAdsMeta
}

interface GraphAccount {
  id: string
  account_id: string
  name: string
  currency: string
  timezone_name: string
  account_status: number
}

export interface GraphCampaign {
  id: string
  name: string
  objective: string
  status: string
  effective_status: string
  daily_budget?: string
  lifetime_budget?: string
  start_time?: string
  stop_time?: string
  adsets?: { data: { daily_budget?: string; lifetime_budget?: string; effective_status?: string }[] }
}

interface GraphInsight {
  campaign_id: string
  date_start: string
  spend?: string
  impressions?: string
  clicks?: string
  actions?: { action_type: string; value: string }[]
  action_values?: { action_type: string; value: string }[]
}

/** How far back ad results are read the first time: enough to compare a month with the one before. */
const HISTORY_DAYS = 90

const ACCOUNT_STATUS: Record<number, string> = {
  1: 'active',
  2: 'disabled',
  3: 'unsettled (a payment is overdue)',
  7: 'pending a risk review',
  8: 'pending settlement',
  9: 'in a grace period',
  100: 'pending closure',
  101: 'closed'
}

const CAMPAIGN_FIELDS = 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time,adsets.limit(50){daily_budget,lifetime_budget,effective_status}'

/** Purchases: Meta reports the same purchases under several action types; take the first present, never add them up. */
const PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase']

export function purchaseValue(list: { action_type: string; value: string }[] | undefined): number {
  for (const t of PURCHASE_TYPES) {
    const hit = list?.find((a) => a.action_type === t)
    if (hit) return Number(hit.value) || 0
  }
  return 0
}

/** Meta effective_status → what the owner sees. */
export function campaignStatus(effective: string, stopTime: string | null | undefined): 'active' | 'paused' | 'in_review' | 'ended' | 'error' {
  if (stopTime && Date.parse(stopTime) < Date.now() && effective !== 'PAUSED') return 'ended'
  switch (effective) {
    case 'ACTIVE':
      return 'active'
    case 'IN_PROCESS':
    case 'PENDING_REVIEW':
    case 'PREAPPROVED':
      return 'in_review'
    case 'DISAPPROVED':
    case 'WITH_ISSUES':
    case 'PENDING_BILLING_INFO':
      return 'error'
    case 'ARCHIVED':
    case 'DELETED':
      return 'ended'
    default:
      return 'paused'
  }
}

export const OBJECTIVES = {
  sales: { objective: 'OUTCOME_SALES', optimization: 'OFFSITE_CONVERSIONS' },
  traffic: { objective: 'OUTCOME_TRAFFIC', optimization: 'LINK_CLICKS' },
  engagement: { objective: 'OUTCOME_ENGAGEMENT', optimization: 'POST_ENGAGEMENT' },
  awareness: { objective: 'OUTCOME_AWARENESS', optimization: 'REACH' }
} as const

export function objectiveOf(metaObjective: string): 'sales' | 'traffic' | 'engagement' | 'leads' | 'awareness' {
  if (/SALES|CONVERSIONS|CATALOG/.test(metaObjective)) return 'sales'
  if (/TRAFFIC|LINK_CLICKS/.test(metaObjective)) return 'traffic'
  if (/LEAD/.test(metaObjective)) return 'leads'
  if (/AWARENESS|REACH/.test(metaObjective)) return 'awareness'
  return 'engagement'
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Meta Marketing API (Graph v27.0) for the owner's own ad account: connection check, ad account
 * and Page selection, campaign and daily results sync, and campaign changes. Every change is
 * confirmed by reading it back from Meta before it is reported as done.
 */
@Injectable()
export class MetaAdsService {
  fetchImpl: FetchLike | undefined
  /** How long to wait for Meta to finish processing an uploaded video. */
  videoWaitMs = 180_000

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(AutomationEventsService) private readonly automationEvents: AutomationEventsService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async credentialsFor(businessId: string): Promise<MetaCreds> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'meta_ads' } } })
    if (!row || row.status === 'disconnected') throw new ProviderError('auth', 'Connect Meta Ads first.')
    const settings = (row.settings ?? {}) as Record<string, string>
    const secrets = await this.credentials.reveal(businessId, 'meta_ads')
    if (!secrets.accessToken) throw new ProviderError('auth', 'Add a Meta access token first.')
    return {
      accessToken: secrets.accessToken,
      appSecret: secrets.appSecret,
      appId: settings.appId,
      adAccountId: settings.adAccountId ? actId(settings.adAccountId) : undefined,
      pageId: settings.pageId,
      instagramAccountId: settings.instagramAccountId,
      pixelId: settings.pixelId,
      status: row.status,
      enabled: row.enabled,
      meta: (row.meta ?? {}) as MetaAdsMeta
    }
  }

  client(businessId: string, c: Pick<MetaCreds, 'accessToken' | 'appSecret'>): MetaClient {
    return new MetaClient(c.accessToken, c.appSecret, { fetch: this.fetchImpl, log: this.historyFor(businessId) })
  }

  private historyFor(businessId: string): (e: LogEntry) => void {
    const record = this.logs.recorder(businessId, 'meta_ads')
    return (e) => {
      if (e.ok && e.action.startsWith('meta.sync.')) return
      record(e)
    }
  }

  private async patch(businessId: string, data: Prisma.IntegrationUpdateInput, metaPatch?: Partial<MetaAdsMeta>): Promise<void> {
    if (metaPatch) {
      const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, select: { meta: true } })
      data.meta = { ...((row?.meta ?? {}) as object), ...metaPatch } as Prisma.InputJsonValue
    }
    await this.db.integration.update({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, data })
  }

  /**
   * Reach and frequency for a whole period, per campaign and for the account. Meta counts each person
   * once per period, so these can't be added up from days and are asked for directly.
   */
  async reach(businessId: string, range: { from: string; to: string }): Promise<{ account: { reach: number; frequency: number | null } | null; campaigns: Map<string, { reach: number; frequency: number | null }> }> {
    const creds = await this.credentialsFor(businessId)
    const account = await this.adAccountRow(businessId, creds)
    const client = this.client(businessId, creds)
    const params = { time_range: JSON.stringify({ since: range.from, until: range.to }), fields: 'campaign_id,reach,frequency' }
    const read = (r: { reach?: string; frequency?: string }) => ({ reach: Number(r.reach ?? 0), frequency: r.frequency ? Math.round(Number(r.frequency) * 100) / 100 : null })
    const path = `${actId(account.externalId)}/insights`
    const [total, rows] = await Promise.all([
      client.all<{ reach?: string; frequency?: string }>('meta.sync.reach', path, { ...params, level: 'account', fields: 'reach,frequency' }, 1),
      client.all<{ campaign_id: string; reach?: string; frequency?: string }>('meta.sync.reach', path, { ...params, level: 'campaign' }, 2000)
    ])
    return { account: total[0] ? read(total[0]) : null, campaigns: new Map(rows.map((r) => [r.campaign_id, read(r)])) }
  }

  /* ------------------------------------------------------------ connection ---- */

  /**
   * Checks the token with Meta: who it belongs to, its permissions and expiry (when the app secret
   * is given), the ad account and the Page. Picks the ad account / Page automatically when the
   * token can see exactly one. Only a successful check marks Meta Ads as connected.
   */
  async check(businessId: string): Promise<{ ok: boolean; message: string; firstSync: boolean }> {
    const creds = await this.credentialsFor(businessId)
    const client = this.client(businessId, creds)
    const def = integrationDef('meta_ads')
    const notes: NonNullable<MetaAdsMeta['notes']> = []
    try {
      const me = await client.get<{ id: string; name: string }>('meta.check', 'me', { fields: 'id,name' })
      const perms = await client.get<{ data: { permission: string; status: string }[] }>('meta.check.permissions', 'me/permissions')
      const scopes = perms.data.filter((p) => p.status === 'granted').map((p) => p.permission)
      if (!scopes.includes('ads_read') && !scopes.includes('ads_management')) {
        throw new ProviderError('permission', 'This token can’t see ads. Generate it with the ads_management and ads_read permissions.')
      }
      if (!scopes.includes('ads_management')) notes.push({ tone: 'warning', text: 'This token can only read results. Add the ads_management permission to create, pause or change campaigns from NEXORA.' })

      // Token type and expiry need the app's own credentials (debug_token).
      let token: MetaAdsMeta['token'] = { type: null, expiresAt: null, appMatches: null }
      if (creds.appId && creds.appSecret) {
        const app = new MetaClient(`${creds.appId}|${creds.appSecret}`, undefined, { fetch: this.fetchImpl, log: this.historyFor(businessId) })
        const dbg = await app.get<{ data: { is_valid: boolean; app_id: string; type?: string; expires_at?: number } }>('meta.check.token', 'debug_token', { input_token: creds.accessToken })
        const expires = dbg.data.expires_at ? new Date(dbg.data.expires_at * 1000) : null
        token = { type: dbg.data.type ?? null, expiresAt: expires?.toISOString() ?? null, appMatches: dbg.data.app_id === creds.appId }
        if (!token.appMatches) notes.push({ tone: 'warning', text: 'This token was made for a different Meta app than the App ID you entered.' })
        if (expires) {
          const days = Math.round((expires.getTime() - Date.now()) / 86_400_000)
          notes.push({ tone: 'warning', text: `This token expires in ${days <= 0 ? 'less than a day' : `${days} day${days === 1 ? '' : 's'}`}. Use a system user token that never expires so ads keep syncing.` })
        }
      } else {
        notes.push({ tone: 'info', text: 'Add your App ID and App secret (Advanced) so NEXORA can check when the token expires and sign every request.' })
      }

      const accounts = await client.all<GraphAccount>('meta.check.accounts', 'me/adaccounts', { fields: 'id,account_id,name,currency,timezone_name,account_status' }, 500)
      let adAccountId = creds.adAccountId
      if (!adAccountId && accounts.length === 1) {
        adAccountId = accounts[0]!.id
        await this.saveSetting(businessId, 'adAccountId', adAccountId)
      }
      if (!adAccountId) {
        const msg = accounts.length ? 'Choose the ad account NEXORA should use.' : 'This token can’t see any ad account. Assign your ad account to the system user in Business Settings, then check again.'
        await this.patch(businessId, { status: 'error', checkedAt: new Date(), lastError: msg, account: null }, { user: me, scopes, token, notes })
        await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
        return { ok: false, message: msg, firstSync: false }
      }
      const acc = await client.get<GraphAccount & { disable_reason?: number }>('meta.check.account', adAccountId, { fields: 'id,account_id,name,currency,timezone_name,account_status,disable_reason' })
      if (acc.account_status !== 1) notes.push({ tone: 'warning', text: `Meta reports this ad account as ${ACCOUNT_STATUS[acc.account_status] ?? `status ${acc.account_status}`}. Ads can’t run until that is resolved in Meta.` })

      // The Page ads are published from.
      let page: MetaAdsMeta['page'] = null
      let pageId = creds.pageId
      if (!pageId && scopes.includes('pages_show_list')) {
        const pages = await client.all<{ id: string; name: string }>('meta.check.pages', 'me/accounts', { fields: 'id,name' }, 100).catch(() => [])
        if (pages.length === 1) {
          pageId = pages[0]!.id
          await this.saveSetting(businessId, 'pageId', pageId)
        }
      }
      if (pageId) {
        const p = await client.get<{ id: string; name: string }>('meta.check.page', pageId, { fields: 'id,name' }).catch((e: unknown) => {
          notes.push({ tone: 'warning', text: `NEXORA can’t open the Facebook Page ${pageId} with this token${e instanceof ProviderError ? ` (${e.userMessage})` : ''}. New ads need it.` })
          return null
        })
        page = p ? { id: p.id, name: p.name } : null
      } else notes.push({ tone: 'info', text: 'Choose the Facebook Page your ads are published from. You need it to create new ads; results and pausing work without it.' })

      const missing = (def.permissions ?? []).filter((p) => !p.optional && !scopes.includes(p.scope))
      if (missing.length && scopes.includes('ads_management')) notes.push({ tone: 'warning', text: `Missing permissions: ${missing.map((m) => m.label.toLowerCase()).join(', ')}.` })

      const account = { id: acc.id, name: acc.name, currency: acc.currency, timezone: acc.timezone_name, status: acc.account_status }
      await this.db.metaAdAccount.upsert({
        where: { businessId_externalId: { businessId, externalId: acc.account_id } },
        create: { businessId, externalId: acc.account_id, name: acc.name.slice(0, 191), currency: acc.currency, timezone: acc.timezone_name, accountStatus: acc.account_status },
        update: { name: acc.name.slice(0, 191), currency: acc.currency, timezone: acc.timezone_name, accountStatus: acc.account_status }
      })
      const firstSync = !creds.meta.cursors?.insightsFullAt || creds.meta.account?.id !== acc.id
      await this.patch(
        businessId,
        { status: 'connected', checkedAt: new Date(), lastError: null, account: `${acc.name} · ${acc.id}`.slice(0, 191) },
        { user: me, scopes, token, account, page, notes, ...(firstSync ? { cursors: {} } : {}) }
      )
      await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      void this.logs.record(businessId, 'meta_ads', { action: 'meta.connected', ok: true, durationMs: 0, message: `Connected to ${acc.name}` })
      return { ok: true, message: `Connected to ${acc.name} (${acc.currency}).`, firstSync }
    } catch (e) {
      const message = e instanceof ProviderError ? e.userMessage : 'NEXORA couldn’t check the connection. Please try again.'
      if (!(e instanceof ProviderError)) this.log.error({ err: e }, 'meta check failed')
      else this.log.warn({ kind: e.kind, detail: e.detail }, 'meta check failed')
      const temporary = e instanceof ProviderError && e.retryable && creds.status === 'connected'
      await this.patch(businessId, { status: temporary ? 'connected' : 'error', checkedAt: new Date(), lastError: message.slice(0, 500) })
      await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      return { ok: false, message, firstSync: false }
    }
  }

  private async saveSetting(businessId: string, key: string, value: string): Promise<void> {
    const row = await this.db.integration.findUniqueOrThrow({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, select: { settings: true } })
    await this.db.integration.update({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, data: { settings: { ...((row.settings ?? {}) as object), [key]: value } } })
  }

  /** Ad accounts, Pages and Instagram accounts this token can use, for the owner to choose from. */
  async choices(businessId: string): Promise<IntegrationChoice[]> {
    const creds = await this.credentialsFor(businessId)
    const client = this.client(businessId, creds)
    const accounts = await client.all<GraphAccount>('meta.choices.accounts', 'me/adaccounts', { fields: 'id,account_id,name,currency,timezone_name,account_status' }, 500)
    const out: IntegrationChoice[] = [
      {
        key: 'adAccountId',
        label: 'Ad account',
        value: creds.adAccountId ?? null,
        options: accounts.map((a) => ({ value: a.id, label: a.name, detail: `${a.id} · ${a.currency}${a.account_status === 1 ? '' : ` · ${ACCOUNT_STATUS[a.account_status] ?? 'not active'}`}` }))
      }
    ]
    const pages = await client.all<{ id: string; name: string; instagram_business_account?: { id: string; username?: string } }>('meta.choices.pages', 'me/accounts', { fields: 'id,name,instagram_business_account{id,username}' }, 100).catch(() => null)
    if (pages) {
      out.push({ key: 'pageId', label: 'Facebook Page', value: creds.pageId ?? null, options: pages.map((p) => ({ value: p.id, label: p.name, detail: p.id })) })
      const ig = pages.filter((p) => p.instagram_business_account).map((p) => ({ value: p.instagram_business_account!.id, label: p.instagram_business_account!.username ? `@${p.instagram_business_account!.username}` : p.instagram_business_account!.id, detail: `Linked to ${p.name}` }))
      if (ig.length) out.push({ key: 'instagramAccountId', label: 'Instagram account', value: creds.instagramAccountId ?? null, options: ig })
    }
    return out
  }

  /* ------------------------------------------------------------------ sync ---- */

  async adAccountRow(businessId: string, creds: MetaCreds) {
    if (!creds.adAccountId) throw new ProviderError('invalid', 'Choose the ad account NEXORA should use.')
    const externalId = creds.adAccountId.replace(/^act_/, '')
    const row = await this.db.metaAdAccount.findUnique({ where: { businessId_externalId: { businessId, externalId } } })
    if (!row) throw new ProviderError('invalid', 'Check the Meta Ads connection first.')
    return row
  }

  /**
   * Fresh results for automations: "ads.synced" (spending alerts) and one "campaign.results" per
   * running campaign (suggestions, automatic pauses and budgets, owner workflows). Raised only when
   * something listens; each automation then acts at most once per campaign per day.
   */
  private async raiseAutomationEvents(businessId: string, adAccountId: string): Promise<void> {
    try {
      const on = { businessId, enabled: true, pausedAt: null }
      const [campaignListeners, workflows, spend] = await Promise.all([
        this.db.automationSetting.count({ where: { ...on, key: { in: ['ads.recommendations', 'ads.auto_pause', 'ads.auto_budget'] } } }),
        this.db.workflow.count({ where: { ...on, trigger: 'campaign.results' } }),
        this.db.automationSetting.count({ where: { ...on, key: 'business.spend_alerts' } })
      ])
      const at = new Date()
      const stamp = at.toISOString().slice(0, 16)
      const events: NewEvent[] = []
      if (spend) events.push({ type: 'ads.synced', dedupeKey: `ads.synced:${stamp}`, occurredAt: at })
      if (campaignListeners || workflows) {
        const running = await this.db.campaign.findMany({ where: { businessId, adAccountId, status: { in: ['active', 'in_review'] } }, select: { id: true }, take: 500 })
        for (const c of running) events.push({ type: 'campaign.results', subjectId: c.id, dedupeKey: `campaign.results:${c.id}:${stamp}`, occurredAt: at })
      }
      await this.automationEvents.emitNow(businessId, events)
    } catch (err) {
      this.log.warn({ err: String(err), businessId }, 'ad results were synced but automations could not be told')
    }
  }

  /**
   * Campaigns (status, budgets) and daily results. Full: the last 90 days, read in 30-day parts;
   * otherwise the days since the last sync, and at least 3 because Meta still corrects recent days.
   */
  async sync(businessId: string, opts: { full?: boolean } = {}): Promise<{ campaigns: number; insightRows: number; skipped?: string }> {
    const creds = await this.credentialsFor(businessId)
    if (creds.status !== 'connected' || !creds.enabled) return { campaigns: 0, insightRows: 0, skipped: 'not connected or switched off' }
    const account = await this.adAccountRow(businessId, creds)
    const client = this.client(businessId, creds)
    const started = Date.now()
    try {
      const acc = await client.get<GraphAccount>('meta.sync.account', actId(account.externalId), { fields: 'id,account_id,name,currency,timezone_name,account_status' })
      if (acc.account_status !== account.accountStatus) await this.db.metaAdAccount.update({ where: { id: account.id }, data: { accountStatus: acc.account_status } })

      const campaigns = await client.all<GraphCampaign>('meta.sync.campaigns', `${actId(account.externalId)}/campaigns`, { fields: CAMPAIGN_FIELDS }, 2000)
      for (const c of campaigns) await this.upsertCampaign(businessId, account.id, account.currency, c)

      const full = opts.full || !creds.meta.cursors?.insightsFullAt || !creds.meta.cursors.insightsSince
      const until = new Date()
      const lastDays = creds.meta.lastSync ? Math.ceil((until.getTime() - Date.parse(creds.meta.lastSync.at)) / 86_400_000) + 1 : 3
      const days = full ? HISTORY_DAYS : Math.min(HISTORY_DAYS, Math.max(3, lastDays))
      const day = (d: Date) => d.toISOString().slice(0, 10)
      const ago = (n: number) => new Date(until.getTime() - n * 86_400_000)
      const rows: GraphInsight[] = []
      for (let from = days; from >= 0; from -= 30) {
        rows.push(
          ...(await client.all<GraphInsight>(
            'meta.sync.insights',
            `${actId(account.externalId)}/insights`,
            {
              level: 'campaign',
              time_increment: 1,
              time_range: JSON.stringify({ since: day(ago(from)), until: day(ago(Math.max(0, from - 29))) }),
              fields: 'campaign_id,date_start,spend,impressions,clicks,actions,action_values'
            },
            20_000
          ))
        )
      }
      for (const r of rows) {
        const data = {
          spend: Number(r.spend ?? 0).toFixed(2),
          impressions: Number(r.impressions ?? 0),
          clicks: Number(r.clicks ?? 0),
          purchases: Math.round(purchaseValue(r.actions)),
          purchaseValue: purchaseValue(r.action_values).toFixed(2)
        }
        const date = new Date(`${r.date_start}T00:00:00Z`)
        await this.db.insightDaily.upsert({
          where: { businessId_level_entityId_date: { businessId, level: 'campaign', entityId: r.campaign_id, date } },
          create: { businessId, level: 'campaign', entityId: r.campaign_id, date, ...data },
          update: data
        })
      }
      await this.db.metaAdAccount.update({ where: { id: account.id }, data: { syncedAt: new Date() } })
      const lastSync = { at: new Date().toISOString(), campaigns: campaigns.length, insightRows: rows.length }
      await this.patch(businessId, { lastSyncAt: new Date(), lastError: null }, { lastSync, cursors: { ...creds.meta.cursors, ...(full ? { insightsFullAt: new Date().toISOString(), insightsSince: day(ago(HISTORY_DAYS)) } : {}) } })
      if (full) void this.logs.record(businessId, 'meta_ads', { action: 'meta.sync', ok: true, durationMs: Date.now() - started, message: `${campaigns.length} campaigns and ${rows.length} days of results brought in` })
      await this.events.publish(businessId, 'ads.changed', ADS_DEPENDENTS)
      await this.events.publish(businessId, 'integration.changed', ['integrations.list'])
      await this.raiseAutomationEvents(businessId, account.id)
      return { campaigns: campaigns.length, insightRows: rows.length }
    } catch (e) {
      if (e instanceof ProviderError && !e.retryable) {
        await this.patch(businessId, { status: e.kind === 'auth' ? 'error' : undefined, lastError: e.userMessage.slice(0, 500) })
        await this.events.publish(businessId, 'integration.changed', INTEGRATION_SCREENS)
      }
      throw e
    }
  }

  async upsertCampaign(businessId: string, adAccountId: string, currency: string, c: GraphCampaign, createdByNexora = false) {
    const adsetBudgets = (c.adsets?.data ?? []).filter((a) => a.effective_status !== 'DELETED' && a.effective_status !== 'ARCHIVED')
    const campaignLevel = c.daily_budget !== undefined || c.lifetime_budget !== undefined
    const daily = campaignLevel ? fromMinor(c.daily_budget, currency) : adsetBudgets.reduce((n, a) => n + (fromMinor(a.daily_budget, currency) ?? 0), 0) || null
    const data = {
      name: c.name.slice(0, 255),
      objective: c.objective.slice(0, 32),
      status: campaignStatus(c.effective_status, c.stop_time),
      metaStatus: c.status.slice(0, 16),
      effectiveStatus: c.effective_status.slice(0, 32),
      budgetLevel: campaignLevel ? 'campaign' : 'adset',
      dailyBudget: daily === null ? null : daily.toFixed(2),
      lifetimeBudget: campaignLevel ? (fromMinor(c.lifetime_budget, currency)?.toFixed(2) ?? null) : null,
      startTime: c.start_time ? new Date(c.start_time) : null,
      stopTime: c.stop_time ? new Date(c.stop_time) : null
    }
    return this.db.campaign.upsert({
      where: { adAccountId_externalId: { adAccountId, externalId: c.id } },
      create: { businessId, adAccountId, externalId: c.id, createdByNexora, ...data },
      update: data
    })
  }

  /* --------------------------------------------------------------- changes ---- */

  /** Reads one campaign back from Meta (the confirmation step after every change). */
  async readCampaign(client: MetaClient, externalId: string): Promise<GraphCampaign> {
    return client.get<GraphCampaign>('meta.campaign.read', externalId, { fields: CAMPAIGN_FIELDS })
  }

  /** Turns a campaign on or off in Meta, then confirms Meta applied it. */
  async setStatus(businessId: string, campaignId: string, status: 'ACTIVE' | 'PAUSED'): Promise<{ before: GraphCampaign; after: GraphCampaign }> {
    const { client, campaign, account } = await this.forCampaign(businessId, campaignId)
    const before = await this.readCampaign(client, campaign.externalId)
    await client.post('meta.campaign.status', campaign.externalId, { status })
    const after = await this.readCampaign(client, campaign.externalId)
    if (after.status !== status) throw new ProviderError('unavailable', 'Meta accepted the change but still shows the old status. Check again in a minute.')
    await this.upsertCampaign(businessId, account.id, account.currency, after)
    return { before, after }
  }

  /** Changes a campaign's daily budget (Advantage campaign budget only), then confirms it. */
  async setDailyBudget(businessId: string, campaignId: string, amount: number): Promise<{ before: GraphCampaign; after: GraphCampaign }> {
    const { client, campaign, account } = await this.forCampaign(businessId, campaignId)
    const before = await this.readCampaign(client, campaign.externalId)
    if (before.daily_budget === undefined) {
      throw new ProviderError('invalid', before.lifetime_budget !== undefined ? 'This campaign has a total budget, not a daily one. Change it in Meta Ads Manager.' : 'This campaign’s budget is set per ad set. Change it in Meta Ads Manager.')
    }
    const minor = toMinor(amount, account.currency)
    await client.post('meta.campaign.budget', campaign.externalId, { daily_budget: minor })
    const after = await this.readCampaign(client, campaign.externalId)
    if (Number(after.daily_budget) !== minor) throw new ProviderError('unavailable', 'Meta accepted the change but still shows the old budget. Check again in a minute.')
    await this.upsertCampaign(businessId, account.id, account.currency, after)
    return { before, after }
  }

  async renameCampaign(businessId: string, campaignId: string, name: string): Promise<void> {
    const { client, campaign, account } = await this.forCampaign(businessId, campaignId)
    await client.post('meta.campaign.rename', campaign.externalId, { name })
    const after = await this.readCampaign(client, campaign.externalId)
    if (after.name !== name) throw new ProviderError('unavailable', 'Meta accepted the change but still shows the old name. Check again in a minute.')
    await this.upsertCampaign(businessId, account.id, account.currency, after)
  }

  private async forCampaign(businessId: string, campaignId: string) {
    const creds = await this.credentialsFor(businessId)
    if (creds.status !== 'connected' || !creds.enabled) throw new ProviderError('auth', 'Meta Ads isn’t connected, so NEXORA can’t change campaigns.')
    const campaign = await this.db.campaign.findFirst({ where: { id: campaignId, businessId }, include: { adAccount: true } })
    if (!campaign) throw new ProviderError('not_found', 'This campaign no longer exists.')
    if (creds.adAccountId && actId(campaign.adAccount.externalId) !== creds.adAccountId) throw new ProviderError('invalid', 'This campaign belongs to a different ad account than the one connected.')
    return { client: this.client(businessId, creds), campaign, account: campaign.adAccount, creds }
  }

  /**
   * Creates a complete ad in Meta: campaign (Advantage campaign budget) → ad set → creative → ad.
   * Everything is created PAUSED, so nothing spends until it is switched on separately. If a step
   * fails, the half-built campaign is deleted again so nothing is left behind.
   */
  async createAd(
    businessId: string,
    input: {
      name: string
      objective: keyof typeof OBJECTIVES | 'leads'
      dailyBudget: number
      durationDays: number
      countries: string[]
      primaryText: string
      headline: string
      description: string
      link: string
      media: { id: string; kind: string; storageKey: string; mimeType: string; name: string; metaAccountId: string | null; metaImageHash: string | null; metaVideoId: string | null }
      mediaPath: string
    }
  ): Promise<{ campaign: GraphCampaign; steps: string[] }> {
    const creds = await this.credentialsFor(businessId)
    if (creds.status !== 'connected' || !creds.enabled) throw new ProviderError('auth', 'Meta Ads isn’t connected.')
    if (!creds.meta.scopes?.includes('ads_management')) throw new ProviderError('permission', 'The Meta token can only read results. Add the ads_management permission to create ads.')
    const account = await this.adAccountRow(businessId, creds)
    if (!creds.pageId) throw new ProviderError('invalid', 'Choose the Facebook Page your ads are published from (Integrations → Meta Ads).')
    if (input.objective === 'leads') throw new ProviderError('invalid', 'Leads ads need a lead form, which NEXORA can’t build yet. Choose another goal.')
    const goal = OBJECTIVES[input.objective]
    const pixelId = input.objective === 'sales' ? await this.pixelFor(businessId, creds) : null
    if (input.objective === 'sales' && !pixelId) throw new ProviderError('invalid', 'Sales ads need your Meta pixel. Connect Meta Conversions API or add the pixel ID under Meta Ads → Advanced.')

    const client = this.client(businessId, creds)
    const act = actId(account.externalId)
    const steps: string[] = []
    const media = await this.mediaOnMeta(businessId, client, act, input.media, input.mediaPath)
    steps.push(media.kind === 'image' ? 'Photo uploaded to Meta' : 'Video uploaded and processed by Meta')

    const created = await client.post<{ id: string }>('meta.create.campaign', `${act}/campaigns`, {
      name: input.name,
      objective: goal.objective,
      status: 'PAUSED',
      special_ad_categories: [],
      buying_type: 'AUCTION',
      daily_budget: toMinor(input.dailyBudget, account.currency),
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP'
    })
    steps.push('Campaign created (paused)')
    try {
      const start = new Date(Date.now() + 5 * 60_000)
      const end = new Date(start.getTime() + input.durationDays * 86_400_000)
      const adset = await client.post<{ id: string }>('meta.create.adset', `${act}/adsets`, {
        name: `${input.name} — ad set`,
        campaign_id: created.id,
        optimization_goal: goal.optimization,
        billing_event: 'IMPRESSIONS',
        ...(pixelId ? { promoted_object: { pixel_id: pixelId, custom_event_type: 'PURCHASE' } } : {}),
        targeting: { geo_locations: { countries: input.countries }, age_min: 18, targeting_automation: { advantage_audience: 1 } },
        start_time: start.toISOString(),
        end_time: end.toISOString(),
        status: 'ACTIVE'
      })
      steps.push('Audience and schedule set')
      const cta = { type: 'SHOP_NOW', value: { link: input.link } }
      const story =
        media.kind === 'image'
          ? { page_id: creds.pageId, ...(creds.instagramAccountId ? { instagram_user_id: creds.instagramAccountId } : {}), link_data: { image_hash: media.imageHash, link: input.link, message: input.primaryText, name: input.headline, ...(input.description ? { description: input.description } : {}), call_to_action: cta } }
          : { page_id: creds.pageId, ...(creds.instagramAccountId ? { instagram_user_id: creds.instagramAccountId } : {}), video_data: { video_id: media.videoId, image_url: media.thumbnail, message: input.primaryText, title: input.headline, ...(input.description ? { link_description: input.description } : {}), call_to_action: cta } }
      const creative = await client.post<{ id: string }>('meta.create.creative', `${act}/adcreatives`, { name: `${input.name} — creative`.slice(0, 100), object_story_spec: story })
      steps.push('Ad design saved')
      await client.post<{ id: string }>('meta.create.ad', `${act}/ads`, { name: `${input.name} — ad`, adset_id: adset.id, creative: { creative_id: creative.id }, status: 'ACTIVE' })
      steps.push('Ad created; Meta reviews it before it can run')
    } catch (e) {
      // Leave nothing half-built behind.
      await client.post('meta.create.rollback', created.id, { status: 'DELETED' }).catch((err: unknown) => this.log.warn({ err }, 'could not delete the half-built campaign'))
      throw e
    }
    const campaign = await this.readCampaign(client, created.id)
    await this.upsertCampaign(businessId, account.id, account.currency, campaign, true)
    return { campaign, steps }
  }

  private async pixelFor(businessId: string, creds: MetaCreds): Promise<string | null> {
    if (creds.pixelId) return creds.pixelId
    const capi = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'meta_conversions' } }, select: { settings: true, status: true } })
    const id = (capi?.settings as Record<string, string> | null)?.datasetId
    return capi && capi.status !== 'disconnected' && id ? id : null
  }

  /** Uploads the photo or video to the ad account once; later ads reuse the stored hash / id. */
  private async mediaOnMeta(
    businessId: string,
    client: MetaClient,
    act: string,
    m: { id: string; kind: string; mimeType: string; name: string; metaAccountId: string | null; metaImageHash: string | null; metaVideoId: string | null },
    path: string
  ): Promise<{ kind: 'image'; imageHash: string } | { kind: 'video'; videoId: string; thumbnail: string }> {
    const sameAccount = m.metaAccountId === act
    if (m.kind === 'image') {
      if (sameAccount && m.metaImageHash) return { kind: 'image', imageHash: m.metaImageHash }
      const bytes = (await readFile(path)).toString('base64')
      const res = await client.post<{ images: Record<string, { hash: string }> }>('meta.media.image', `${act}/adimages`, { bytes })
      const hash = Object.values(res.images ?? {})[0]?.hash
      if (!hash) throw new ProviderError('invalid', 'Meta didn’t accept the photo.')
      await this.db.mediaAsset.update({ where: { id: m.id }, data: { metaAccountId: act, metaImageHash: hash } })
      return { kind: 'image', imageHash: hash }
    }
    let videoId = sameAccount ? m.metaVideoId : null
    if (!videoId) {
      const blob = await openAsBlob(path, { type: m.mimeType })
      const res = await client.upload<{ id: string }>('meta.media.video', `${act}/advideos`, { name: m.name.slice(0, 250) }, { name: m.name, blob })
      videoId = res.id
      await this.db.mediaAsset.update({ where: { id: m.id }, data: { metaAccountId: act, metaVideoId: videoId } })
    }
    const deadline = Date.now() + this.videoWaitMs
    for (;;) {
      const v = await client.get<{ status?: { video_status?: string } }>('meta.media.video_status', videoId, { fields: 'status' })
      const s = v.status?.video_status
      if (s === 'ready') break
      if (s === 'error') throw new ProviderError('invalid', 'Meta couldn’t process this video. Try another file.')
      if (Date.now() > deadline) throw new ProviderError('unavailable', 'Meta is still processing the video. Try publishing again in a few minutes.')
      await sleep(5_000)
    }
    const thumbs = await client.get<{ data: { uri: string; is_preferred?: boolean }[] }>('meta.media.thumbnail', `${videoId}/thumbnails`, { fields: 'uri,is_preferred' })
    const thumb = thumbs.data.find((t) => t.is_preferred) ?? thumbs.data[0]
    if (!thumb) throw new ProviderError('unavailable', 'Meta hasn’t made a preview image for the video yet. Try again in a minute.')
    return { kind: 'video', videoId, thumbnail: thumb.uri }
  }
}
