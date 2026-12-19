import { Inject, Injectable } from '@nestjs/common'
import type { ActivityItem, AnalyticsReport, CostSettings, DashboardSummary, DateRange, Expense, Granularity, ProductCost } from '@nexora/shared'
import { AUTOMATIONS } from '@nexora/shared'
import { addDays, localParts, zonedTime } from '../automations/time'
import { notFound } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { isOn } from '../automations/state'
import { SettingsService } from '../settings/settings.service'
import { AnalyticsDataService, type Dataset } from './data.service'
import { pct, round2 } from './profit'
import { checkRange, previousRange, rangeDays } from './range'
import { median } from './stats'

const PROFIT_SCREENS = ['analytics.report', 'analytics.costs', 'analytics.productCosts', 'analytics.expenses', 'dashboard.summary'] as const

export interface SupportStats {
  conversations: number
  incoming: number
  aiReplies: number
  ownerReplies: number
  automatic: number
  medianReplyMinutes: number | null
  handovers: number
  reasons: { reason: string; n: number }[]
  /** Waiting for a person right now, whatever the period. */
  waiting: number
  aiResolvedPct: number | null
  byChannel: Record<'wa_baileys' | 'wa_cloud' | 'messenger' | 'instagram', number>
}

/** Sales, profit and cost figures for the Analytics screen, the dashboard, reports and the assistant. */
@Injectable()
export class AnalyticsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AnalyticsDataService) private readonly data: AnalyticsDataService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  async report(businessId: string, range: DateRange, granularity: Granularity): Promise<AnalyticsReport> {
    checkRange(range)
    const before = previousRange(range)
    const d = await this.data.load(businessId, { from: before.from, to: range.to })
    const now = this.data.period(d, range)
    const previous = this.data.period(d, before)
    const products = await this.db.product.findMany({ where: { businessId, id: { in: now.products.map((p) => p.productId).filter((x): x is string => !!x) } }, select: { id: true, title: true, variants: { select: { available: true } } } })
    const byId = new Map(products.map((p) => [p.id, p]))
    return {
      range,
      granularity,
      sources: d.sources,
      totals: now.totals,
      previous: previous.totals,
      completeness: now.completeness,
      conversion: await this.conversion(d, range),
      series: buckets(range, granularity).map((b) => {
        const t = this.data.period(d, b).totals
        return { period: b.from, orders: t.orders, sales: t.sales, netRevenue: t.netRevenue, adSpend: t.adSpend, netProfit: t.netProfit }
      }),
      products: now.products.slice(0, 200).map((p, i) => {
        const row = p.productId ? byId.get(p.productId) : undefined
        const stock = row?.variants.map((v) => v.available).filter((n): n is number => n !== null) ?? []
        return { id: p.productId ?? `line-${i}`, title: row?.title ?? p.title, units: p.units, sales: p.sales, cost: p.cost, profit: p.profit, marginPct: p.marginPct, available: stock.length ? stock.reduce((a, b) => a + b, 0) : null }
      }),
      expenses: this.data.expenses(d, { from: range.from, to: range.to < d.today ? range.to : d.today }),
      campaigns: await this.campaigns(d, range)
    }
  }

  private async campaigns(d: Dataset, r: DateRange): Promise<AnalyticsReport['campaigns']> {
    const by = new Map<string, { spend: number; revenue: number; purchases: number }>()
    for (const a of d.ads) {
      if (a.date < r.from || a.date > r.to) continue
      const c = by.get(a.entityId) ?? { spend: 0, revenue: 0, purchases: 0 }
      c.spend += a.spend
      c.revenue += a.value
      c.purchases += a.purchases
      by.set(a.entityId, c)
    }
    const names = new Map((await this.db.campaign.findMany({ where: { businessId: d.businessId, externalId: { in: [...by.keys()] } }, select: { id: true, externalId: true, name: true } })).map((c) => [c.externalId, c]))
    return [...by]
      .map(([id, c]) => ({ id: names.get(id)?.id ?? id, name: names.get(id)?.name ?? 'Deleted campaign', spend: round2(c.spend), revenue: round2(c.revenue), roas: c.spend > 0 ? round2(c.revenue / c.spend) : null, purchases: c.purchases }))
      .filter((c) => c.spend > 0 || c.revenue > 0)
      .sort((a, b) => b.spend - a.spend)
  }

  private async conversion(d: Dataset, r: DateRange): Promise<AnalyticsReport['conversion']> {
    const ads = d.ads.filter((a) => a.date >= r.from && a.date <= r.to)
    const clicks = ads.reduce((s, a) => s + a.clicks, 0)
    const purchases = ads.reduce((s, a) => s + a.purchases, 0)
    const orders = await this.db.order.groupBy({ by: ['confirmation'], where: { businessId: d.businessId, isTest: false, placedAt: { gte: zonedTime(d.tz, r.from, '00:00'), lt: zonedTime(d.tz, addDays(r.to, 1), '00:00') }, confirmation: { in: ['confirmed', 'no_response', 'awaiting_reply'] } }, _count: true })
    const asked = orders.reduce((s, o) => s + o._count, 0)
    const confirmed = orders.find((o) => o.confirmation === 'confirmed')?._count ?? 0
    return [
      { key: 'store_visits', label: 'Store visitors who bought', value: null, reason: 'Shopify doesn’t share visitor numbers with NEXORA. You find this rate in Shopify’s own analytics.' },
      { key: 'ad_clicks', label: 'Ad clicks that became a sale', value: clicks ? pct(purchases, clicks) : null, reason: clicks ? null : d.sources.meta ? 'No ad clicks in this period.' : 'Connect Meta Ads to see this.' },
      { key: 'confirmation', label: 'Orders confirmed by customers', value: asked ? pct(confirmed, asked) : null, reason: asked ? null : 'No confirmations were asked for in this period.' }
    ]
  }

  /* ------------------------------------------------------------------ costs ---- */

  costs(businessId: string): Promise<CostSettings> {
    return this.settings.get(businessId, 'analytics.costs')
  }

  async updateCosts(businessId: string, input: CostSettings): Promise<CostSettings> {
    const saved = await this.settings.set(businessId, 'analytics.costs', input)
    await this.changed(businessId)
    return saved
  }

  private changed(businessId: string): Promise<void> {
    return this.events.publish(businessId, 'costs.changed', [...PROFIT_SCREENS])
  }

  async productCosts(businessId: string, show: 'missing' | 'all'): Promise<ProductCost[]> {
    const rows = await this.db.variant.findMany({
      where: { product: { businessId, status: { not: 'archived' } }, ...(show === 'missing' ? { unitCost: null, ownerCost: null } : {}) },
      select: { id: true, title: true, price: true, unitCost: true, ownerCost: true, product: { select: { title: true } } },
      take: 5000
    })
    const sold = await this.db.orderItem.groupBy({ by: ['variantId'], where: { variantId: { in: rows.map((r) => r.id) }, order: { businessId, isTest: false, cancelledAt: null, placedAt: { gte: new Date(Date.now() - 90 * 86_400_000) } } }, _sum: { quantity: true } })
    const by = new Map(sold.map((s) => [s.variantId, s._sum.quantity ?? 0]))
    return rows
      .map((r) => ({ variantId: r.id, title: r.title === 'Default Title' ? r.product.title : `${r.product.title} — ${r.title}`, price: Number(r.price), storeCost: r.unitCost === null ? null : Number(r.unitCost), ownerCost: r.ownerCost === null ? null : Number(r.ownerCost), sold: by.get(r.id) ?? 0 }))
      .sort((a, b) => b.sold - a.sold || a.title.localeCompare(b.title))
      .slice(0, 500)
  }

  async setProductCost(businessId: string, variantId: string, cost: number | null): Promise<void> {
    const r = await this.db.variant.updateMany({ where: { id: variantId, product: { businessId } }, data: { ownerCost: cost === null ? null : cost.toFixed(2) } })
    if (r.count !== 1) throw notFound('product')
    await this.changed(businessId)
  }

  /* --------------------------------------------------------------- expenses ---- */

  async expenses(businessId: string): Promise<Expense[]> {
    return (await this.db.expense.findMany({ where: { businessId }, orderBy: [{ startsOn: 'desc' }, { createdAt: 'desc' }], take: 1000 })).map(toExpense)
  }

  async saveExpense(businessId: string, input: Omit<Expense, 'id'>, id?: string): Promise<Expense> {
    const data = { label: input.label, category: input.category, amount: input.amount.toFixed(2), repeats: input.repeats, startsOn: new Date(`${input.startsOn}T00:00:00Z`), endsOn: input.repeats === 'monthly' && input.endsOn ? new Date(`${input.endsOn}T00:00:00Z`) : null }
    if (id) {
      const r = await this.db.expense.updateMany({ where: { id, businessId }, data })
      if (r.count !== 1) throw notFound('expense')
    }
    const row = id ? await this.db.expense.findUniqueOrThrow({ where: { id } }) : await this.db.expense.create({ data: { businessId, ...data } })
    await this.changed(businessId)
    return toExpense(row)
  }

  async deleteExpense(businessId: string, id: string): Promise<void> {
    const r = await this.db.expense.deleteMany({ where: { id, businessId } })
    if (r.count !== 1) throw notFound('expense')
    await this.changed(businessId)
  }

  /* -------------------------------------------------------------- dashboard ---- */

  async dashboard(businessId: string, range: DateRange): Promise<DashboardSummary> {
    checkRange(range)
    const before = previousRange(range)
    const d = await this.data.load(businessId, { from: before.from, to: range.to })
    const now = this.data.period(d, range)
    const prev = this.data.period(d, before)
    const start = zonedTime(d.tz, range.from, '00:00')
    const end = zonedTime(d.tz, addDays(range.to, 1), '00:00')
    const inRange = { gte: start, lt: end }
    const [pending, activeCampaigns, byChannel, open, needsHuman, ai, channels, low, settings, failed] = await Promise.all([
      this.db.order.count({ where: { businessId, isTest: false, cancelledAt: null, confirmation: { in: ['pending', 'awaiting_reply'] }, placedAt: inRange } }),
      this.db.campaign.count({ where: { businessId, status: 'active' } }),
      this.incomingByChannel(businessId, inRange),
      this.db.conversation.count({ where: { businessId, status: 'open' } }),
      this.db.conversation.count({ where: { businessId, status: 'open', needsHuman: true } }),
      this.aiResolved(businessId, inRange),
      this.db.integration.count({ where: { businessId, status: 'connected', enabled: true, kind: { in: ['wa_baileys', 'wa_cloud', 'messenger', 'instagram'] } } }),
      this.lowStock(businessId),
      this.db.automationSetting.findMany({ where: { businessId } }),
      this.db.automationRun.count({ where: { businessId, status: 'failed', finishedAt: { gte: zonedTime(d.tz, d.today, '00:00') } } })
    ])
    const rows = new Map(settings.map((s) => [s.key, s]))
    const t = now.totals
    const p = prev.totals
    return {
      range,
      sources: { ...d.sources, messaging: channels > 0 },
      orders: { total: { value: t.orders, previous: p.orders }, confirmed: t.confirmed, pending, cancelled: t.cancelled },
      revenue: { value: t.sales, previous: p.sales },
      profit: { value: t.netProfit, previous: p.netProfit, completeness: now.completeness },
      adSpend: { value: t.adSpend, previous: p.adSpend },
      roas: { value: t.roas, previous: p.roas },
      activeCampaigns,
      messages: { whatsapp: byChannel.wa_baileys + byChannel.wa_cloud, messenger: byChannel.messenger, instagram: byChannel.instagram },
      support: { open, needsHuman, aiResolvedPct: ai },
      inventoryAlerts: low,
      automations: { enabled: AUTOMATIONS.filter((a) => isOn(a, rows.get(a.key)) && !rows.get(a.key)?.pausedAt).length, total: AUTOMATIONS.length, failedToday: failed },
      series: rangeDays(range).map((date) => {
        const x = this.data.period(d, { from: date, to: date }).totals
        return { date, revenue: x.sales, orders: x.orders, adSpend: x.adSpend }
      })
    }
  }

  async incomingByChannel(businessId: string, at: { gte: Date; lt: Date }): Promise<Record<'wa_baileys' | 'wa_cloud' | 'messenger' | 'instagram', number>> {
    const kinds = ['wa_baileys', 'wa_cloud', 'messenger', 'instagram'] as const
    const counts = await Promise.all(kinds.map((kind) => this.db.message.count({ where: { businessId, direction: 'in', createdAt: at, conversation: { channel: { kind } } } })))
    return Object.fromEntries(kinds.map((k, i) => [k, counts[i]!])) as Record<(typeof kinds)[number], number>
  }

  /** Of the conversations the AI answered in a period, how many no person had to take part in. */
  async aiResolved(businessId: string, at: { gte: Date; lt: Date }): Promise<number | null> {
    const answered = await this.db.conversation.count({ where: { businessId, messages: { some: { author: 'ai', status: { not: 'failed' }, createdAt: at } } } })
    if (!answered) return null
    const alone = await this.db.conversation.count({ where: { businessId, needsHuman: false, AND: [{ messages: { some: { author: 'ai', status: { not: 'failed' }, createdAt: at } } }, { messages: { none: { author: 'owner', createdAt: at } } }], OR: [{ handoverAt: null }, { handoverAt: { lt: at.gte } }] } })
    return pct(alone, answered)
  }

  async lowStock(businessId: string, limit = 10): Promise<DashboardSummary['inventoryAlerts']> {
    const config = (await this.db.automationSetting.findUnique({ where: { businessId_key: { businessId, key: 'business.inventory_alerts' } }, select: { config: true } }))?.config as { threshold?: number } | null
    const threshold = Number(config?.threshold ?? 5)
    const rows = await this.db.variant.findMany({ where: { product: { businessId, status: 'active' }, available: { not: null, lte: threshold } }, select: { title: true, available: true, product: { select: { id: true, title: true } } }, orderBy: { available: 'asc' }, take: limit })
    return rows.map((v) => ({ productId: v.product.id, title: v.title === 'Default Title' ? v.product.title : `${v.product.title} (${v.title})`, available: v.available!, threshold }))
  }

  /** Conversations in a period: who answered, how fast, and what had to go to a person. */
  async support(businessId: string, range: DateRange): Promise<SupportStats> {
    checkRange(range)
    const { tz } = await this.data.zone(businessId)
    const at = { gte: zonedTime(tz, range.from, '00:00'), lt: zonedTime(tz, addDays(range.to, 1), '00:00') }
    const [messages, byChannel, handovers, waiting, aiResolvedPct] = await Promise.all([
      this.db.message.findMany({ where: { businessId, createdAt: at, status: { not: 'failed' } }, select: { conversationId: true, direction: true, author: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 50_000 }),
      this.incomingByChannel(businessId, at),
      this.db.conversation.findMany({ where: { businessId, handoverAt: at }, select: { handoverReason: true } }),
      this.db.conversation.count({ where: { businessId, status: 'open', needsHuman: true } }),
      this.aiResolved(businessId, at)
    ])
    const asked = new Map<string, number>()
    const waits: number[] = []
    for (const m of messages) {
      if (m.direction === 'in') {
        if (!asked.has(m.conversationId)) asked.set(m.conversationId, m.createdAt.getTime())
      } else if (m.author !== 'system' && asked.has(m.conversationId)) {
        waits.push((m.createdAt.getTime() - asked.get(m.conversationId)!) / 60_000)
        asked.delete(m.conversationId)
      }
    }
    const reasons = new Map<string, number>()
    for (const h of handovers) {
      const r = h.handoverReason ?? 'No reason noted'
      reasons.set(r, (reasons.get(r) ?? 0) + 1)
    }
    return {
      conversations: new Set(messages.filter((m) => m.direction === 'in').map((m) => m.conversationId)).size,
      incoming: messages.filter((m) => m.direction === 'in').length,
      aiReplies: messages.filter((m) => m.author === 'ai').length,
      ownerReplies: messages.filter((m) => m.author === 'owner').length,
      automatic: messages.filter((m) => m.author === 'system').length,
      medianReplyMinutes: median(waits),
      handovers: handovers.length,
      reasons: [...reasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 10),
      waiting,
      aiResolvedPct,
      byChannel
    }
  }

  /** What happened lately, from the records themselves. */
  async activity(businessId: string, limit: number): Promise<ActivityItem[]> {
    const { tz } = await this.data.zone(businessId)
    const since = zonedTime(tz, addDays(localParts(tz).date, -14), '00:00')
    const [log, handovers, runs, ads] = await Promise.all([
      this.db.activityLog.findMany({ where: { businessId }, orderBy: { at: 'desc' }, take: limit }),
      this.db.conversation.findMany({ where: { businessId, handoverAt: { gte: since } }, select: { id: true, handoverAt: true, handoverReason: true, contact: { select: { name: true } } }, orderBy: { handoverAt: 'desc' }, take: limit }),
      this.db.automationRun.findMany({ where: { businessId, status: { in: ['succeeded', 'failed'] }, finishedAt: { gte: since } }, select: { id: true, status: true, summary: true, detail: true, finishedAt: true }, orderBy: { finishedAt: 'desc' }, take: limit }),
      this.db.adAction.findMany({ where: { businessId, status: 'executed', createdAt: { gte: since } }, select: { id: true, kind: true, createdAt: true, campaign: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: limit })
    ])
    const items: ActivityItem[] = [
      ...log.map((a) => ({ id: a.id, at: a.at.toISOString(), kind: a.kind as ActivityItem['kind'], title: a.title, detail: a.detail, amount: a.amount === null ? null : Number(a.amount), tone: a.tone as ActivityItem['tone'], href: a.href })),
      ...handovers.map((c) => ({ id: `h-${c.id}`, at: c.handoverAt!.toISOString(), kind: 'message' as const, title: `${c.contact.name} needed a person`, detail: c.handoverReason, amount: null, tone: 'warning' as const, href: `/inbox/?id=${c.id}` })),
      ...runs.map((r) => ({ id: r.id, at: r.finishedAt!.toISOString(), kind: 'automation' as const, title: r.summary, detail: r.detail?.slice(0, 200) ?? null, amount: null, tone: r.status === 'failed' ? ('danger' as const) : ('success' as const), href: '/automations/?tab=history' })),
      ...ads.map((a) => ({ id: a.id, at: a.createdAt.toISOString(), kind: 'ad' as const, title: AD_ACTION[a.kind] ?? 'Ad changed', detail: a.campaign?.name ?? null, amount: null, tone: 'info' as const, href: '/ads/' }))
    ]
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
  }
}

const AD_ACTION: Record<string, string> = { status: 'Campaign switched on or off', budget: 'Ad budget changed', rename: 'Campaign renamed', create: 'Campaign created' }

function toExpense(e: { id: string; label: string; category: string; amount: unknown; repeats: string; startsOn: Date; endsOn: Date | null }): Expense {
  return { id: e.id, label: e.label, category: e.category as Expense['category'], amount: Number(e.amount), repeats: e.repeats === 'monthly' ? 'monthly' : 'once', startsOn: e.startsOn.toISOString().slice(0, 10), endsOn: e.endsOn?.toISOString().slice(0, 10) ?? null }
}

/** Days, weeks (starting Monday) or calendar months; the first and last may be shorter. */
export function buckets(r: DateRange, g: Granularity): DateRange[] {
  const out: DateRange[] = []
  for (const day of rangeDays(r)) {
    const first = g === 'day' || (g === 'week' && new Date(`${day}T00:00:00Z`).getUTCDay() === 1) || (g === 'month' && day.endsWith('-01'))
    if (!out.length || first) out.push({ from: day, to: day })
    else out.at(-1)!.to = day
  }
  return out
}
