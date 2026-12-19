import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { AdsInsights, AiWriting, AnalyticsReport, CellType, DateRange, Insights, Observation, Report, ReportKind, ReportListItem, ReportSection } from '@nexora/shared'
import type { z } from 'zod'
import { AdsService } from '../ads/ads.service'
import { addDays } from '../automations/time'
import { notFound } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { AnalyticsService, type SupportStats } from './analytics.service'
import { AnalyticsDataService } from './data.service'
import { observe } from './observations'
import { checkRange, previousRange, rangeDays } from './range'
import { AnalyticsWriter } from './writer.service'

type Cell = string | number | null
type Figure = ReportSection['figures'][number]

/** What is kept of a report: the figures as they were on the day it was made. */
interface Stored {
  currency: string
  sections: ReportSection[]
  observations: Observation[]
  missing: z.infer<typeof Report>['missing']
  ai: AiWriting
}

const TITLES: Record<ReportKind, string> = { daily: 'Daily report', weekly: 'Weekly report', monthly: 'Monthly report', sales: 'Sales report', advertising: 'Advertising report', profit: 'Profit report', support: 'Customer support report' }
const CHANNELS = { wa_baileys: 'WhatsApp (linked phone)', wa_cloud: 'WhatsApp Business', messenger: 'Messenger', instagram: 'Instagram' } as const
const CATEGORY: Record<string, string> = { rent: 'Rent', salaries: 'Salaries', packaging: 'Packaging', software: 'Software', marketing: 'Other marketing', taxes: 'Taxes and duties', other: 'Other' }
const NO_AI = 'Daily reports are saved without AI text, to keep AI costs low.'

export const dateText = (d: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
export const rangeText = (r: DateRange) => (r.from === r.to ? dateText(r.from) : `${dateText(r.from)} – ${dateText(r.to)}`)

interface Material {
  now: AnalyticsReport
  before: AnalyticsReport
  ads: AdsInsights
  support: SupportStats
  supportBefore: SupportStats
  observations: Observation[]
  currency: string
}

/** Insights and saved reports. Figures come from AnalyticsService; AI only writes about them. */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AnalyticsService) private readonly analytics: AnalyticsService,
    @Inject(AnalyticsDataService) private readonly data: AnalyticsDataService,
    @Inject(AdsService) private readonly ads: AdsService,
    @Inject(AnalyticsWriter) private readonly writer: AnalyticsWriter,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  private async material(businessId: string, range: DateRange): Promise<Material> {
    checkRange(range)
    const before = previousRange(range)
    const { currency, today } = await this.data.zone(businessId)
    const [now, old, ads, support, supportBefore, lowStock] = await Promise.all([
      this.analytics.report(businessId, range, 'day'),
      this.analytics.report(businessId, before, 'day'),
      this.ads.performance(businessId, range),
      this.analytics.support(businessId, range),
      this.analytics.support(businessId, before),
      this.analytics.lowStock(businessId, 20)
    ])
    return { now, before: old, ads, support, supportBefore, currency, observations: observe({ now, before: old, currency, today, days: rangeDays(range).length, lowStock, support }) }
  }

  /* -------------------------------------------------------------- insights ---- */

  async latestInsights(businessId: string): Promise<Insights | null> {
    const row = await this.db.report.findFirst({ where: { businessId, kind: 'insights' }, orderBy: { createdAt: 'desc' } })
    return row ? toInsights(row) : null
  }

  /** Looks at a period now. Works without AI: the observations are always there. */
  async insights(businessId: string, range: DateRange): Promise<Insights> {
    const m = await this.material(businessId, range)
    const ai = await this.writer.write(businessId, 'insights', rangeText(range), m.observations)
    const row = await this.db.report.create({ data: { businessId, kind: 'insights', title: 'Insights', ...days(range), data: { observations: m.observations, ai } as unknown as Prisma.InputJsonValue } })
    // Only the latest few are ever shown.
    const old = await this.db.report.findMany({ where: { businessId, kind: 'insights' }, orderBy: { createdAt: 'desc' }, skip: 10, select: { id: true } })
    if (old.length) await this.db.report.deleteMany({ where: { id: { in: old.map((o) => o.id) }, businessId } })
    await this.events.publish(businessId, 'insights.created', ['analytics.insights'])
    return toInsights(row)
  }

  /* --------------------------------------------------------------- reports ---- */

  async list(businessId: string): Promise<ReportListItem[]> {
    const rows = await this.db.report.findMany({ where: { businessId, kind: { not: 'insights' } }, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, kind: true, title: true, fromDay: true, toDay: true, createdAt: true, createdBy: true } })
    return rows.map(toItem)
  }

  async get(businessId: string, id: string): Promise<Report> {
    const row = await this.db.report.findFirst({ where: { id, businessId, kind: { not: 'insights' } } })
    if (!row) throw notFound('report')
    return { ...toItem(row), ...(row.data as unknown as Stored) }
  }

  async remove(businessId: string, id: string): Promise<void> {
    const r = await this.db.report.deleteMany({ where: { id, businessId, kind: { not: 'insights' } } })
    if (r.count !== 1) throw notFound('report')
    await this.events.publish(businessId, 'report.changed', ['reports.list'])
  }

  async generate(businessId: string, kind: ReportKind, range: DateRange, createdBy: 'owner' | 'schedule' = 'owner'): Promise<Report> {
    if (createdBy === 'schedule') {
      // A repeated step finds the report it already made.
      const made = await this.db.report.findFirst({ where: { businessId, kind, createdBy, ...days(range) }, select: { id: true } })
      if (made) return this.get(businessId, made.id)
    }
    const m = await this.material(businessId, range)
    const observations = kind === 'advertising' ? only(m.observations, ['campaign', 'spend', 'missing']) : kind === 'support' ? only(m.observations, ['support']) : kind === 'profit' ? only(m.observations, ['sales', 'profit', 'product', 'missing', 'spend']) : kind === 'sales' ? only(m.observations, ['sales', 'product', 'inventory']) : m.observations
    const ai = createdBy === 'schedule' && kind === 'daily' ? { summary: null, suggestions: [], model: null, unavailable: NO_AI } : await this.writer.write(businessId, 'report', rangeText(range), observations)
    const data: Stored = { currency: m.currency, sections: this.sections(kind, m), observations, missing: kind === 'support' || kind === 'advertising' ? [] : m.now.completeness.missing, ai }
    const row = await this.db.report.create({ data: { businessId, kind, title: `${TITLES[kind]}, ${rangeText(range)}`, ...days(range), createdBy, data: data as unknown as Prisma.InputJsonValue } })
    await this.events.publish(businessId, 'report.changed', ['reports.list'])
    return { ...toItem(row), ...data }
  }

  /** The Analytics screen as a document. Not saved. */
  async snapshot(businessId: string, range: DateRange): Promise<Report> {
    const m = await this.material(businessId, range)
    const profit = this.sections('profit', m)
    return {
      id: '', kind: 'profit', title: `Analytics, ${rangeText(range)}`, range, createdAt: new Date().toISOString(), createdBy: 'owner', currency: m.currency,
      sections: [...profit, ...this.sections('sales', m).filter((s) => s.title === 'Day by day'), ...this.sections('advertising', m)],
      observations: m.observations, missing: m.now.completeness.missing,
      ai: { summary: null, suggestions: [], model: null, unavailable: null }
    }
  }

  sections(kind: ReportKind, m: Material): ReportSection[] {
    switch (kind) {
      case 'sales':
        return [sales(m), conversion(m), byDay(m), products(m, 200)]
      case 'advertising':
        return [adTotals(m), campaignTable(m), adDays(m)]
      case 'profit':
        return [profit(m), products(m, 200), expenses(m)]
      case 'support':
        return support(m)
      case 'daily':
        return [sales(m), profit(m), adTotals(m), products(m, 5), support(m)[0]!]
      default:
        return [sales(m), profit(m), adTotals(m), campaignTable(m), products(m, 15), byDay(m), support(m)[0]!]
    }
  }
}

const only = (list: Observation[], kinds: Observation['kind'][]) => list.filter((o) => kinds.includes(o.kind))
const days = (r: DateRange) => ({ fromDay: new Date(`${r.from}T00:00:00Z`), toDay: new Date(`${r.to}T00:00:00Z`) })
const day = (d: Date) => d.toISOString().slice(0, 10)

function toItem(r: { id: string; kind: string; title: string; fromDay: Date; toDay: Date; createdAt: Date; createdBy: string }): ReportListItem {
  return { id: r.id, kind: r.kind as ReportKind, title: r.title, range: { from: day(r.fromDay), to: day(r.toDay) }, createdAt: r.createdAt.toISOString(), createdBy: r.createdBy === 'schedule' ? 'schedule' : 'owner' }
}

function toInsights(r: { id: string; fromDay: Date; toDay: Date; createdAt: Date; data: unknown }): Insights {
  const d = r.data as { observations: Observation[]; ai: AiWriting }
  return { id: r.id, range: { from: day(r.fromDay), to: day(r.toDay) }, createdAt: r.createdAt.toISOString(), observations: d.observations, ai: d.ai }
}

/* ------------------------------------------------------------ the sections ---- */

const fig = (label: string, type: CellType, value: Cell, previous: Cell = null, note: string | null = null): Figure => ({ label, type, value, previous, note })
const section = (title: string, figures: Figure[], table: ReportSection['table'] = null, note: string | null = null): ReportSection => ({ title, figures, table, note })
const col = (label: string, type: CellType = 'text') => ({ label, type })

function sales(m: Material): ReportSection {
  const t = m.now.totals
  const p = m.before.totals
  return section('Sales', [
    fig('Sales', 'money', t.sales, p.sales, 'What customers were charged, with shipping and tax'),
    fig('Orders', 'number', t.orders, p.orders),
    fig('Average order', 'money', t.averageOrderValue, p.averageOrderValue),
    fig('Refunds and returns', 'money', t.refunds, p.refunds),
    fig('Confirmed orders', 'number', t.confirmed, p.confirmed),
    fig('Cancelled orders', 'number', t.cancelled, p.cancelled, 'Not counted in sales'),
    fig('Returned orders', 'number', t.returned, p.returned)
  ])
}

function conversion(m: Material): ReportSection {
  return section('Conversion', m.now.conversion.map((c) => fig(c.label, 'percent', c.value, m.before.conversion.find((x) => x.key === c.key)?.value ?? null, c.reason)))
}

function profit(m: Material): ReportSection {
  const t = m.now.totals
  const p = m.before.totals
  const c = m.now.completeness
  const minus = (n: number | null) => (n === null ? null : n === 0 ? 0 : -n)
  const row = (label: string, a: number | null, b: number | null): Cell[] => [label, a, b]
  return section(
    'Profit',
    [
      fig('Net revenue', 'money', t.netRevenue, p.netRevenue, 'Sales without refunds and tax'),
      fig('Gross profit', 'money', t.grossProfit, p.grossProfit, t.grossProfit === null ? 'Not calculated: costs are missing' : 'Net revenue without product costs'),
      fig('Net profit', 'money', t.netProfit, p.netProfit, t.netProfit === null ? 'Not calculated: costs are missing' : 'What is left after every cost'),
      fig('Gross margin', 'percent', t.grossMarginPct, p.grossMarginPct),
      fig('Net margin', 'percent', t.netMarginPct, p.netMarginPct)
    ],
    {
      columns: [col('From sales to net profit'), col('This period', 'money'), col('Period before', 'money')],
      rows: [
        row('Sales', t.sales, p.sales),
        row('Refunds and returns', minus(t.refunds), minus(p.refunds)),
        row('Tax', minus(t.tax), minus(p.tax)),
        row('Net revenue', t.netRevenue, p.netRevenue),
        row(t.grossProfit === null ? 'Product costs (only the known ones)' : 'Product costs', minus(t.productCost), minus(p.productCost)),
        row('Gross profit', t.grossProfit, p.grossProfit),
        row('Shipping', minus(t.shippingCost), minus(p.shippingCost)),
        row('Cash-on-delivery fees', minus(t.codFees), minus(p.codFees)),
        row('Payment fees', minus(t.paymentFees), minus(p.paymentFees)),
        row('Other costs per order', minus(t.otherCosts), minus(p.otherCosts)),
        row('Ads', minus(t.adSpend), minus(p.adSpend)),
        row('Other expenses', minus(t.expenses), minus(p.expenses)),
        row('Net profit', t.netProfit, p.netProfit)
      ]
    },
    [...c.missing.map((i) => i.text), ...c.notes].join(' ') || null
  )
}

function expenses(m: Material): ReportSection {
  return section('Other expenses', [], { columns: [col('Category'), col('Amount', 'money')], rows: m.now.expenses.map((e) => [CATEGORY[e.category] ?? e.category, e.amount]) }, 'Monthly expenses are spread over the days of the month.')
}

function products(m: Material, limit: number): ReportSection {
  const list = m.now.products
  return section(limit <= 20 ? 'Best-selling products' : 'Products', [], {
    columns: [col('Product'), col('Units', 'number'), col('Sales', 'money'), col('Product cost', 'money'), col('Left after cost', 'money'), col('Margin', 'percent'), col('In stock', 'number')],
    rows: list.slice(0, limit).map((p) => [p.title, p.units, p.sales, p.cost, p.profit, p.marginPct, p.available])
  }, 'Without refunds, shipping and tax. An empty cost means NEXORA doesn’t know it.')
}

function byDay(m: Material): ReportSection {
  return section('Day by day', [], {
    columns: [col('Day'), col('Orders', 'number'), col('Sales', 'money'), col('Net revenue', 'money'), col('Ads', 'money'), col('Net profit', 'money')],
    rows: m.now.series.map((s) => [dateText(s.period), s.orders, s.sales, s.netRevenue, s.adSpend, s.netProfit])
  })
}

function adTotals(m: Material): ReportSection {
  const t = m.ads.totals
  const p = m.ads.previous
  const money: CellType = m.ads.currency === m.currency ? 'money' : 'number'
  const note = [m.ads.currency === m.currency ? '' : `Ad amounts are in ${m.ads.currency}.`, ...m.ads.unavailable.map((u) => `${u.metric}: ${u.reason}`)].filter(Boolean).join(' ')
  return section('Meta Ads', [
    fig('Spend', money, t.spend, p.spend),
    fig('Sales from ads', money, t.conversions > 0 && t.conversionValue === 0 ? null : t.conversionValue, p.conversionValue, 'As reported by Meta'),
    fig('Return on ad spend', 'ratio', t.roas, p.roas),
    fig('Purchases', 'number', t.conversions, p.conversions, 'As reported by Meta'),
    fig('Cost per purchase', money, t.costPerConversion, p.costPerConversion),
    fig('Impressions', 'number', t.impressions, p.impressions),
    fig('People reached', 'number', t.reach),
    fig('Clicks', 'number', t.clicks, p.clicks),
    fig('Click rate', 'percent', t.ctr, p.ctr),
    fig('Cost per click', money, t.cpc, p.cpc),
    fig('Cost per 1,000 views', money, t.cpm, p.cpm)
  ], null, note || null)
}

function campaignTable(m: Material): ReportSection {
  const money: CellType = m.ads.currency === m.currency ? 'money' : 'number'
  return section('Campaigns', [], {
    columns: [col('Campaign'), col('Status'), col('Spend', money), col('Clicks', 'number'), col('Click rate', 'percent'), col('Purchases', 'number'), col('Sales', money), col('Return', 'ratio')],
    rows: m.ads.campaigns.map((c) => [c.name, STATUS[c.status], c.spend, c.clicks, c.ctr, c.conversions, c.conversionValue, c.roas])
  })
}
const STATUS = { active: 'On', paused: 'Paused', in_review: 'In review', draft: 'Draft', ended: 'Ended', error: 'Problem' } as const

function adDays(m: Material): ReportSection {
  const money: CellType = m.ads.currency === m.currency ? 'money' : 'number'
  return section('Ads day by day', [], { columns: [col('Day'), col('Spend', money), col('Impressions', 'number'), col('Clicks', 'number'), col('Purchases', 'number'), col('Sales', money)], rows: m.ads.series.map((s) => [dateText(s.date), s.spend, s.impressions, s.clicks, s.conversions, s.conversionValue]) })
}

function support(m: Material): ReportSection[] {
  const s = m.support
  const p = m.supportBefore
  return [
    section('Customer support', [
      fig('Customers who wrote', 'number', s.conversations, p.conversations),
      fig('Messages received', 'number', s.incoming, p.incoming),
      fig('Answered by AI', 'number', s.aiReplies, p.aiReplies),
      fig('Answered by you', 'number', s.ownerReplies, p.ownerReplies),
      fig('Usual time to answer, in minutes', 'number', s.medianReplyMinutes, p.medianReplyMinutes, 'Half of the answers were faster'),
      fig('Handled by AI alone', 'percent', s.aiResolvedPct, p.aiResolvedPct),
      fig('Passed to you', 'number', s.handovers, p.handovers),
      fig('Waiting for you now', 'number', s.waiting)
    ]),
    section('Messages by channel', [], { columns: [col('Channel'), col('Received', 'number')], rows: (Object.keys(CHANNELS) as (keyof typeof CHANNELS)[]).map((k) => [CHANNELS[k], s.byChannel[k]]) }),
    section('Why conversations were passed to you', [], { columns: [col('Reason'), col('Times', 'number')], rows: s.reasons.map((r) => [r.reason, r.n]) })
  ]
}

/** The period a scheduled report is about, seen from the morning of `today`. */
export function scheduledRange(kind: 'daily' | 'weekly' | 'monthly', today: string): DateRange {
  const to = addDays(today, -1)
  if (kind === 'daily') return { from: to, to }
  if (kind === 'weekly') return { from: addDays(today, -7), to }
  return { from: `${to.slice(0, 7)}-01`, to }
}
