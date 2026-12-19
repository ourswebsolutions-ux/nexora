import { open, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { AdMetrics, AdsInsights, AdsOverview, Campaign, CampaignStatus, CreateCampaignInput, DateRange, MediaAsset, SpendGuard, UpdateCampaignInput } from '@nexora/shared'
import type { Request } from 'express'
import type { Logger } from 'pino'
import { AuditService } from '../audit/audit.service'
import type { AuthContext } from '../auth/sessions.service'
import type { Config } from '../config/env'
import { AppError, conflict, invalid, notFound, providerFailure } from '../core/errors'
import { CONFIG, LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { ADS_DEPENDENTS, MetaAdsService, campaignStatus, objectiveOf, type GraphCampaign } from '../integrations/meta/meta-ads.service'
import { ProviderError } from '../integrations/provider-http'
import { SettingsService } from '../settings/settings.service'

type CampaignRow = Prisma.CampaignGetPayload<object>

export const IMAGE_MAX_BYTES = 30 * 1024 ** 2
export const VIDEO_MAX_BYTES = 1024 ** 3

/** File type from the first bytes, never from the name or the browser's claim. Meta ads take JPG/PNG photos and MP4/MOV videos. */
export function sniffMedia(head: Uint8Array): { kind: 'image' | 'video'; mimeType: string; ext: string } | null {
  const at = (i: number, bytes: number[]) => bytes.every((b, k) => head[i + k] === b)
  if (at(0, [0xff, 0xd8, 0xff])) return { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' }
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', mimeType: 'image/png', ext: 'png' }
  if (at(4, [0x66, 0x74, 0x79, 0x70])) {
    const brand = String.fromCharCode(...head.slice(8, 12))
    return brand === 'qt  ' ? { kind: 'video', mimeType: 'video/quicktime', ext: 'mov' } : { kind: 'video', mimeType: 'video/mp4', ext: 'mp4' }
  }
  return null
}

const STATUS_DETAIL: Record<string, string> = {
  DISAPPROVED: 'Meta rejected this ad. Open it in Meta Ads Manager to see why.',
  WITH_ISSUES: 'Meta reports a problem with this campaign. Open it in Meta Ads Manager to see what to fix.',
  PENDING_BILLING_INFO: 'Meta needs payment details for the ad account before this can run.',
  PENDING_REVIEW: 'Meta is reviewing the ad, usually within a day.',
  IN_PROCESS: 'Meta is applying the latest changes.',
  PREAPPROVED: 'Meta is finishing its review.',
  ADSET_PAUSED: 'The campaign is on, but its ad sets are paused in Meta.',
  CAMPAIGN_PAUSED: 'Paused in Meta.'
}

const STATUSES = new Set<CampaignStatus>(['active', 'paused', 'in_review', 'draft', 'ended', 'error'])
const round2 = (n: number) => Math.round(n * 100) / 100

/** Today (YYYY-MM-DD) in a timezone. */
export function dayIn(timezone: string, d = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

function eachDay(r: DateRange): string[] {
  const out: string[] = []
  const d = new Date(`${r.from}T00:00:00Z`)
  const end = new Date(`${r.to}T00:00:00Z`)
  while (d <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

/** What a campaign can spend per day: its daily budget, or a total budget spread over its days. */
export function dailyEquivalent(c: Pick<CampaignRow, 'dailyBudget' | 'lifetimeBudget' | 'startTime' | 'stopTime'>): number {
  if (c.dailyBudget !== null) return Number(c.dailyBudget)
  if (c.lifetimeBudget !== null && c.startTime && c.stopTime) {
    const days = Math.max(1, Math.ceil((c.stopTime.getTime() - c.startTime.getTime()) / 86_400_000))
    return Number(c.lifetimeBudget) / days
  }
  return 0
}

interface DayRow {
  spend: Prisma.Decimal
  impressions: number
  clicks: number
  purchases: number
  purchaseValue: Prisma.Decimal
}

/** Totals and ratios as Meta defines them. A ratio without a base is null, never zero. */
export function metrics(rows: DayRow[], reach: { reach: number; frequency: number | null } | null): AdMetrics {
  const sum = (f: (r: DayRow) => number) => rows.reduce((s, r) => s + f(r), 0)
  const spend = sum((r) => Number(r.spend))
  const value = sum((r) => Number(r.purchaseValue))
  const impressions = sum((r) => r.impressions)
  const clicks = sum((r) => r.clicks)
  const conversions = sum((r) => r.purchases)
  return {
    spend: round2(spend),
    impressions,
    reach: reach?.reach ?? null,
    frequency: reach?.frequency ?? null,
    clicks,
    ctr: impressions ? round2((clicks / impressions) * 100) : null,
    cpc: clicks ? round2(spend / clicks) : null,
    cpm: impressions ? round2((spend / impressions) * 1000) : null,
    conversions,
    costPerConversion: conversions ? round2(spend / conversions) : null,
    conversionValue: round2(value),
    roas: spend > 0 && !(conversions > 0 && value === 0) ? round2(value / spend) : null
  }
}

const SPENDING = ['active', 'in_review']

/** Who makes an ad change: the owner (userId) or NEXORA itself (null), e.g. an automatic pause. */
export type Actor = Pick<AuthContext, 'businessId'> & { userId: string | null }

/**
 * The Ads screen: campaigns and results from NEXORA's copy of the Meta ad account, and changes
 * that go to Meta first. Spending limits are checked before anything that can raise spend.
 */
@Injectable()
export class AdsService {
  readonly mediaDir: string

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(MetaAdsService) private readonly meta: MetaAdsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(CONFIG) config: Config,
    @Inject(LOGGER) private readonly log: Logger
  ) {
    this.mediaDir = resolve(config.MEDIA_DIR)
  }

  /* ----------------------------------------------------------------- reads ---- */

  private async connectedAccount(businessId: string) {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, select: { status: true, settings: true } })
    const id = (row?.settings as Record<string, string> | null)?.adAccountId?.replace(/^act_/, '')
    if (!row || row.status === 'disconnected' || !id) return null
    return this.db.metaAdAccount.findUnique({ where: { businessId_externalId: { businessId, externalId: id } } })
  }

  private async insights(businessId: string, range: DateRange, entityIds?: string[]) {
    return this.db.insightDaily.findMany({
      where: { businessId, level: 'campaign', date: { gte: new Date(`${range.from}T00:00:00Z`), lte: new Date(`${range.to}T00:00:00Z`) }, ...(entityIds ? { entityId: { in: entityIds } } : {}) }
    })
  }

  private toApi(c: CampaignRow, rows: { spend: Prisma.Decimal; impressions: number; clicks: number; purchases: number; purchaseValue: Prisma.Decimal }[]): Campaign {
    const spend = round2(rows.reduce((s, r) => s + Number(r.spend), 0))
    const revenue = round2(rows.reduce((s, r) => s + Number(r.purchaseValue), 0))
    const impressions = rows.reduce((s, r) => s + r.impressions, 0)
    const clicks = rows.reduce((s, r) => s + r.clicks, 0)
    const status = STATUSES.has(c.status as CampaignStatus) ? (c.status as CampaignStatus) : 'paused'
    return {
      id: c.id,
      name: c.name,
      objective: objectiveOf(c.objective),
      status,
      dailyBudget: round2(dailyEquivalent(c)),
      spend,
      impressions,
      clicks,
      ctr: impressions ? round2((clicks / impressions) * 100) : null,
      cpc: clicks ? round2(spend / clicks) : null,
      purchases: rows.reduce((s, r) => s + r.purchases, 0),
      revenue,
      roas: spend ? round2(revenue / spend) : null,
      startedAt: c.startTime?.toISOString() ?? null,
      endsAt: c.stopTime?.toISOString() ?? null,
      budgetLevel: c.budgetLevel === 'adset' ? 'adset' : 'campaign',
      statusDetail: STATUS_DETAIL[c.effectiveStatus] ?? null
    }
  }

  async campaigns(businessId: string, range: DateRange): Promise<Campaign[]> {
    const account = await this.connectedAccount(businessId)
    if (!account) return []
    const rows = await this.db.campaign.findMany({ where: { businessId, adAccountId: account.id, NOT: { effectiveStatus: { in: ['DELETED', 'ARCHIVED'] } } }, orderBy: [{ createdAt: 'desc' }], take: 500 })
    const ins = await this.insights(businessId, range, rows.map((r) => r.externalId))
    const order: Record<string, number> = { active: 0, in_review: 1, error: 2, paused: 3, draft: 4, ended: 5 }
    return rows
      .map((c) => this.toApi(c, ins.filter((i) => i.entityId === c.externalId)))
      .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9))
  }

  private async businessDay(businessId: string): Promise<string> {
    const b = await this.db.business.findUniqueOrThrow({ where: { id: businessId }, select: { timezone: true } })
    return dayIn(b.timezone)
  }

  private async spendSince(businessId: string, from: string, campaignIds: string[]): Promise<number> {
    if (!campaignIds.length) return 0
    const r = await this.db.insightDaily.aggregate({ where: { businessId, level: 'campaign', entityId: { in: campaignIds }, date: { gte: new Date(`${from}T00:00:00Z`) } }, _sum: { spend: true } })
    return round2(Number(r._sum.spend ?? 0))
  }

  async overview(businessId: string, range: DateRange): Promise<AdsOverview> {
    const guard = await this.settings.get(businessId, 'ads.spendGuard')
    const account = await this.connectedAccount(businessId)
    const ids = account ? (await this.db.campaign.findMany({ where: { adAccountId: account.id }, select: { externalId: true } })).map((c) => c.externalId) : []
    const ins = ids.length ? await this.insights(businessId, range, ids) : []
    const spend = round2(ins.reduce((s, i) => s + Number(i.spend), 0))
    const revenue = round2(ins.reduce((s, i) => s + Number(i.purchaseValue), 0))
    const impressions = ins.reduce((s, i) => s + i.impressions, 0)
    const clicks = ins.reduce((s, i) => s + i.clicks, 0)
    const today = await this.businessDay(businessId)
    const byDay = new Map<string, { spend: number; revenue: number }>()
    for (const i of ins) {
      const k = i.date.toISOString().slice(0, 10)
      const v = byDay.get(k) ?? { spend: 0, revenue: 0 }
      v.spend += Number(i.spend)
      v.revenue += Number(i.purchaseValue)
      byDay.set(k, v)
    }
    return {
      spend,
      revenue,
      roas: spend ? round2(revenue / spend) : null,
      purchases: ins.reduce((s, i) => s + i.purchases, 0),
      impressions,
      clicks,
      ctr: impressions ? round2((clicks / impressions) * 100) : null,
      cpc: clicks ? round2(spend / clicks) : null,
      spendToday: await this.spendSince(businessId, today, ids),
      spendThisMonth: await this.spendSince(businessId, `${today.slice(0, 7)}-01`, ids),
      series: eachDay(range).map((date) => ({ date, spend: round2(byDay.get(date)?.spend ?? 0), revenue: round2(byDay.get(date)?.revenue ?? 0) })),
      guard
    }
  }

  /* ------------------------------------------------------- spending limits ---- */

  /**
   * Why turning on (or raising) spend is not allowed, or null. Limits must be set first: with no
   * limits NEXORA never switches ads on.
   */
  async spendBlock(businessId: string, addDaily: number, excludeCampaignId?: string): Promise<string | null> {
    const guard = await this.settings.get(businessId, 'ads.spendGuard')
    if (guard.dailyCap <= 0 || guard.monthlyCap <= 0) return 'Set your daily and monthly ad spending limits first (Ads → Spending limits). NEXORA doesn’t switch ads on without them.'
    const account = await this.connectedAccount(businessId)
    const active = account ? await this.db.campaign.findMany({ where: { adAccountId: account.id, status: { in: SPENDING }, ...(excludeCampaignId ? { NOT: { id: excludeCampaignId } } : {}) } }) : []
    const total = round2(active.reduce((s, c) => s + dailyEquivalent(c), 0) + addDaily)
    if (total > guard.dailyCap) return `This would raise daily ad spend to ${total.toFixed(2)}, above your daily limit of ${guard.dailyCap.toFixed(2)}.`
    const today = await this.businessDay(businessId)
    const all = account ? (await this.db.campaign.findMany({ where: { adAccountId: account.id }, select: { externalId: true } })).map((c) => c.externalId) : []
    const month = await this.spendSince(businessId, `${today.slice(0, 7)}-01`, all)
    if (month >= guard.monthlyCap) return `This month’s ad spend (${month.toFixed(2)}) has reached your monthly limit of ${guard.monthlyCap.toFixed(2)}.`
    return null
  }

  private increaseBlock(guard: SpendGuard, from: number, to: number): string | null {
    if (to <= from || from <= 0) return null
    const pct = ((to - from) / from) * 100
    return pct > guard.maxBudgetIncreasePct + 1e-9 ? `A ${pct.toFixed(0)}% increase is above your limit of ${guard.maxBudgetIncreasePct}% at a time.` : null
  }

  /* ----------------------------------------------------------- performance ---- */

  private readonly reachCache = new Map<string, { at: number; value: Awaited<ReturnType<MetaAdsService['reach']>> }>()

  /** People reached can't be added up from days, so Meta is asked for the whole period; the answer is kept for ten minutes. */
  private async reach(businessId: string, range: DateRange): Promise<{ value: Awaited<ReturnType<MetaAdsService['reach']>> | null; reason: string | null }> {
    const key = `${businessId}:${range.from}:${range.to}`
    const hit = this.reachCache.get(key)
    if (hit && Date.now() - hit.at < 600_000) return { value: hit.value, reason: null }
    try {
      const value = await this.meta.reach(businessId, range)
      for (const [k, v] of this.reachCache) if (Date.now() - v.at > 600_000) this.reachCache.delete(k)
      this.reachCache.set(key, { at: Date.now(), value })
      return { value, reason: null }
    } catch (e) {
      if (!(e instanceof ProviderError) && !(e instanceof AppError)) throw e
      return { value: null, reason: `Meta didn’t give the number of people reached just now: ${e instanceof ProviderError ? e.userMessage : e.message}` }
    }
  }

  /** The Analytics view of Meta Ads: Meta's own figures, the period before, and what Meta didn't report. */
  async performance(businessId: string, range: DateRange): Promise<AdsInsights> {
    const days = eachDay(range)
    const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
    const before = { from: shift(range.from, -days.length), to: shift(range.from, -1) }
    const [account, integration, business] = await Promise.all([
      this.connectedAccount(businessId),
      this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, select: { lastSyncAt: true, meta: true } }),
      this.db.business.findUniqueOrThrow({ where: { id: businessId }, select: { currency: true } })
    ])
    const campaigns = account ? await this.db.campaign.findMany({ where: { businessId, adAccountId: account.id } }) : []
    const ids = campaigns.map((c) => c.externalId)
    const rows = ids.length ? await this.insights(businessId, range, ids) : []
    const old = ids.length ? await this.insights(businessId, before, ids) : []
    const reach = account && rows.length ? await this.reach(businessId, range) : { value: null, reason: null }
    const totals = metrics(rows, reach.value?.account ?? null)
    const unavailable: AdsInsights['unavailable'] = []
    const since = (integration?.meta as { cursors?: { insightsSince?: string } } | null)?.cursors?.insightsSince
    if (!account) unavailable.push({ metric: 'All ad results', reason: 'Connect Meta Ads and choose an ad account in Integrations.' })
    else if (since && range.from < since) unavailable.push({ metric: `Results before ${since}`, reason: 'NEXORA copies the last 90 days when you connect and everything after that.' })
    else if (since && before.from < since) unavailable.push({ metric: 'Full comparison', reason: `The period before starts earlier than the first day NEXORA has ad results for (${since}).` })
    if (reach.reason) unavailable.push({ metric: 'Reach and frequency', reason: reach.reason })
    if (totals.conversions > 0 && totals.conversionValue === 0) unavailable.push({ metric: 'Sales value and return', reason: 'Meta counts sales but not their value. Your Meta pixel has to send the order value.' })
    else if (account && totals.clicks > 0 && totals.conversions === 0) unavailable.push({ metric: 'Cost per sale', reason: 'Meta reported no sales. If you did sell through ads, check that your Meta pixel is installed and reports purchases.' })
    const byDay = new Map<string, typeof rows>()
    for (const r of rows) byDay.set(r.date.toISOString().slice(0, 10), [...(byDay.get(r.date.toISOString().slice(0, 10)) ?? []), r])
    return {
      range,
      currency: account?.currency ?? business.currency,
      lastSyncAt: integration?.lastSyncAt?.toISOString() ?? null,
      totals,
      previous: metrics(old, null),
      series: days.map((date) => {
        const m = metrics(byDay.get(date) ?? [], null)
        return { date, spend: m.spend, impressions: m.impressions, clicks: m.clicks, conversions: m.conversions, conversionValue: m.conversionValue }
      }),
      campaigns: campaigns
        .map((c) => {
          const was = metrics(old.filter((r) => r.entityId === c.externalId), null)
          const status = STATUSES.has(c.status as CampaignStatus) ? (c.status as CampaignStatus) : 'paused'
          return { ...metrics(rows.filter((r) => r.entityId === c.externalId), reach.value?.campaigns.get(c.externalId) ?? null), id: c.id, name: c.name, status, previousSpend: was.spend, previousRoas: was.roas }
        })
        .filter((c) => c.impressions > 0 || c.spend > 0 || c.previousSpend > 0)
        .sort((a, b) => b.spend - a.spend),
      unavailable
    }
  }

  /* --------------------------------------------------------------- changes ---- */

  private async record(businessId: string, campaignId: string | null, kind: string, before: unknown, after: unknown, error: string | null): Promise<void> {
    await this.db.adAction.create({
      data: {
        businessId,
        campaignId,
        kind,
        before: before === undefined ? undefined : (before as Prisma.InputJsonValue),
        after: after === undefined ? undefined : (after as Prisma.InputJsonValue),
        status: error ? 'failed' : 'executed',
        error: error?.slice(0, 500) ?? null,
        executedAt: error ? null : new Date()
      }
    })
  }

  private async withMeta<T>(businessId: string, campaignId: string | null, kind: string, before: unknown, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof ProviderError) {
        await this.record(businessId, campaignId, kind, before, undefined, e.userMessage)
        if (e.kind === 'not_found' && campaignId) throw notFound('campaign')
        throw providerFailure(e.userMessage, e.retryable ? 30 : undefined)
      }
      throw e
    }
  }

  private async campaign(businessId: string, id: string): Promise<CampaignRow> {
    const c = await this.db.campaign.findFirst({ where: { id, businessId } })
    if (!c) throw notFound('campaign')
    return c
  }

  private async row(businessId: string, c: CampaignRow): Promise<Campaign> {
    const today = await this.businessDay(businessId)
    const ins = await this.insights(businessId, { from: today, to: today }, [c.externalId])
    return this.toApi(c, ins)
  }

  async setStatus(ctx: Actor, id: string, status: 'active' | 'paused', req?: Request): Promise<{ campaign: Campaign; message: string }> {
    const c = await this.campaign(ctx.businessId, id)
    if (c.status === 'ended') throw conflict('This campaign has ended. Make a new one, or extend it in Meta Ads Manager.')
    if (status === 'active') {
      const block = await this.spendBlock(ctx.businessId, dailyEquivalent(c), c.id)
      if (block) throw conflict(`${block} Change your spending limits to allow it.`)
    }
    const target = status === 'active' ? 'ACTIVE' : 'PAUSED'
    const { before, after } = await this.withMeta(ctx.businessId, c.id, 'status', { status: c.metaStatus }, () => this.meta.setStatus(ctx.businessId, c.id, target))
    await this.record(ctx.businessId, c.id, 'status', { status: before.status }, { status: after.status }, null)
    await this.audit.record({ action: status === 'active' ? 'ads.campaign_activated' : 'ads.campaign_paused', businessId: ctx.businessId, userId: ctx.userId, target: c.externalId, meta: { name: c.name }, req })
    await this.events.publish(ctx.businessId, 'ads.changed', ADS_DEPENDENTS)
    const fresh = await this.campaign(ctx.businessId, id)
    return { campaign: await this.row(ctx.businessId, fresh), message: statusMessage(status, after) }
  }

  async update(ctx: Actor, input: UpdateCampaignInput, req?: Request): Promise<{ campaign: Campaign; message: string }> {
    const c = await this.campaign(ctx.businessId, input.id)
    const done: string[] = []
    if (input.dailyBudget !== undefined && input.dailyBudget !== Number(c.dailyBudget)) {
      if (c.budgetLevel !== 'campaign' || c.dailyBudget === null) throw conflict(c.lifetimeBudget !== null ? 'This campaign has a total budget, not a daily one. Change it in Meta Ads Manager.' : 'This campaign’s budget is set per ad set. Change it in Meta Ads Manager.')
      const guard = await this.settings.get(ctx.businessId, 'ads.spendGuard')
      const from = Number(c.dailyBudget)
      const to = input.dailyBudget
      if (to > from) {
        const block = this.increaseBlock(guard, from, to) ?? (SPENDING.includes(c.status) ? await this.spendBlock(ctx.businessId, to, c.id) : null)
        if (block) throw conflict(`${block} Change your spending limits to allow it.`)
      }
      const { before, after } = await this.withMeta(ctx.businessId, c.id, 'budget', { dailyBudget: from }, () => this.meta.setDailyBudget(ctx.businessId, c.id, to))
      await this.record(ctx.businessId, c.id, 'budget', { dailyBudget: before.daily_budget }, { dailyBudget: after.daily_budget }, null)
      await this.audit.record({ action: 'ads.campaign_budget_changed', businessId: ctx.businessId, userId: ctx.userId, target: c.externalId, meta: { from, to }, req })
      done.push(`Daily budget is now ${to.toFixed(2)}.`)
    }
    if (input.name !== undefined && input.name !== c.name) {
      const name = input.name
      await this.withMeta(ctx.businessId, c.id, 'rename', { name: c.name }, () => this.meta.renameCampaign(ctx.businessId, c.id, name))
      await this.record(ctx.businessId, c.id, 'rename', { name: c.name }, { name }, null)
      await this.audit.record({ action: 'ads.campaign_renamed', businessId: ctx.businessId, userId: ctx.userId, target: c.externalId, meta: { from: c.name, to: name }, req })
      done.push('Name changed.')
    }
    if (done.length) await this.events.publish(ctx.businessId, 'ads.changed', ADS_DEPENDENTS)
    const fresh = await this.campaign(ctx.businessId, c.id)
    return { campaign: await this.row(ctx.businessId, fresh), message: done.length ? `${done.join(' ')} Meta confirmed the change.` : 'Nothing changed.' }
  }

  /* ----------------------------------------------------------------- media ---- */

  /** Checks a file multer saved, keeps it under a random name and records it. Deletes it if it isn't usable. */
  async saveMedia(businessId: string, file: { path: string; originalname: string; size: number }): Promise<MediaAsset> {
    const fh = await open(file.path, 'r')
    const head = new Uint8Array(16)
    try {
      await fh.read(head, 0, 16, 0)
    } finally {
      await fh.close()
    }
    const type = sniffMedia(head)
    const reject = async (msg: string) => {
      await rm(file.path, { force: true })
      return invalid(msg, { file: msg })
    }
    if (!type) throw await reject('Choose a JPG or PNG photo, or an MP4 or MOV video.')
    if (type.kind === 'image' && file.size > IMAGE_MAX_BYTES) throw await reject('Photos can be up to 30 MB.')
    if (type.kind === 'video' && file.size > VIDEO_MAX_BYTES) throw await reject('Videos can be up to 1 GB.')
    const name = (file.originalname || 'Upload').replace(/[\u0000-\u001f]/g, '').slice(0, 191)
    const row = await this.db.mediaAsset.create({ data: { businessId, kind: type.kind, storageKey: file.path.split(/[\\/]/).pop()!, name, mimeType: type.mimeType, bytes: file.size } })
    return { id: row.id, kind: type.kind, name, url: mediaUrl(row.id), size: file.size }
  }

  async mediaFile(businessId: string, id: string): Promise<{ path: string; mimeType: string; bytes: number }> {
    const m = await this.db.mediaAsset.findFirst({ where: { id, businessId } })
    if (!m) throw notFound('file')
    const path = join(this.mediaDir, m.storageKey)
    const s = await stat(path).catch(() => null)
    if (!s) throw notFound('file')
    return { path, mimeType: m.mimeType, bytes: s.size }
  }

  /* -------------------------------------------------------- new campaigns ---- */

  async create(ctx: AuthContext, input: CreateCampaignInput, req: Request): Promise<{ campaign: Campaign; message: string }> {
    const product = await this.db.product.findFirst({ where: { id: input.productId, businessId: ctx.businessId }, include: { store: { select: { url: true } } } })
    if (!product) throw invalid('Choose a product from your store.', { productId: 'Choose a product' })
    const link = product.url || (product.handle && product.store.url ? `${product.store.url.replace(/\/$/, '')}/products/${product.handle}` : null)
    if (!link) throw conflict('This product has no page on your online store, so the ad would have nowhere to send people. Publish it to the Online Store in Shopify, then check again.')
    const media = await this.db.mediaAsset.findFirst({ where: { id: input.mediaId, businessId: ctx.businessId } })
    if (!media) throw invalid('Upload a photo or video for the ad.', { mediaId: 'Upload a photo or video' })
    if (input.action === 'publish') {
      const block = await this.spendBlock(ctx.businessId, input.dailyBudget)
      if (block) throw conflict(`${block} Lower the budget, save it paused instead, or change your spending limits.`)
    }

    const { campaign: created, steps } = await this.withMeta(ctx.businessId, null, 'create', undefined, () =>
      this.meta.createAd(ctx.businessId, {
        name: input.name,
        objective: input.objective,
        dailyBudget: input.dailyBudget,
        durationDays: input.durationDays,
        countries: input.countries.map((c) => c.toUpperCase()),
        primaryText: input.primaryText,
        headline: input.headline,
        description: input.description,
        link,
        media,
        mediaPath: join(this.mediaDir, media.storageKey)
      })
    )
    let row = await this.db.campaign.findFirstOrThrow({ where: { businessId: ctx.businessId, externalId: created.id } })
    await this.record(ctx.businessId, row.id, 'create', undefined, { name: input.name, dailyBudget: input.dailyBudget, objective: input.objective, steps }, null)
    await this.audit.record({ action: 'ads.campaign_created', businessId: ctx.businessId, userId: ctx.userId, target: created.id, meta: { name: input.name, dailyBudget: input.dailyBudget, publish: input.action === 'publish' }, req })

    let message = 'Created in Meta and kept paused. Switch it on from Ads when you’re ready.'
    if (input.action === 'publish') {
      try {
        const { after } = await this.meta.setStatus(ctx.businessId, row.id, 'ACTIVE')
        await this.record(ctx.businessId, row.id, 'status', { status: 'PAUSED' }, { status: after.status }, null)
        message = campaignStatus(after.effective_status, after.stop_time) === 'active' ? 'Published. Meta confirmed the campaign is on.' : 'Published. Meta reviews new ads before they run, usually within a day.'
      } catch (e) {
        const why = e instanceof ProviderError ? e.userMessage : 'Meta didn’t confirm it.'
        await this.record(ctx.businessId, row.id, 'status', { status: 'PAUSED' }, undefined, why)
        message = `Created in Meta but still paused: switching it on failed. ${why}`
        if (!(e instanceof ProviderError)) this.log.error({ err: e }, 'activating a new campaign failed')
      }
      row = await this.campaign(ctx.businessId, row.id)
    }
    await this.events.publish(ctx.businessId, 'ads.changed', ADS_DEPENDENTS)
    return { campaign: await this.row(ctx.businessId, row), message }
  }
}

export const mediaUrl = (id: string) => `/api/v1/ads/media/${id}/file`

function statusMessage(status: 'active' | 'paused', after: GraphCampaign): string {
  if (status === 'paused') return 'Paused. Meta confirmed it; spending stops within a few minutes.'
  const shown = campaignStatus(after.effective_status, after.stop_time)
  if (shown === 'active') return 'Switched on. Meta confirmed it.'
  return `Switched on in Meta. ${STATUS_DETAIL[after.effective_status] ?? `Meta shows it as ${after.effective_status.toLowerCase().replace(/_/g, ' ')}.`}`
}
