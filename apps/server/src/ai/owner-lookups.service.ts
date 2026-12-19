import { Inject, Injectable } from '@nestjs/common'
import { Prisma } from '@nexora/db'
import { integrationDef, type AssistantSource, type DateRange, type IntegrationKind, type ProfitTotals } from '@nexora/shared'
import { AdsService } from '../ads/ads.service'
import { RecommendationsService } from '../ads/recommendations.service'
import { AnalyticsService } from '../analytics/analytics.service'
import { AnalyticsDataService } from '../analytics/data.service'
import { change } from '../analytics/observations'
import { rangeDays } from '../analytics/range'
import { rangeText } from '../analytics/reports.service'
import { money } from '../automations/conditions'
import { addDays, zonedTime } from '../automations/time'
import { PrismaService } from '../core/providers'
import { AiService } from './ai.service'
import { redact } from './grounding'
import { KnowledgeService } from './knowledge.service'

export const LOOKUPS = {
  summary: 'Sales, orders, refunds, costs, gross and net profit and margins of a period, with the same-length period before. Needs from and to.',
  products: 'Products sold in a period: units, sales, profit and stock. Needs from and to.',
  ads: 'Meta Ads of a period: spend, sales, return, clicks and every campaign. Needs from and to.',
  orders: 'Orders of a period: how many per status, and the newest ones. Needs from and to. query: an order number or customer name to find one order in any period, otherwise empty.',
  messages: 'Customer conversations waiting for an answer right now.',
  support: 'Customer support of a period: messages, AI and own answers, speed, handovers. Needs from and to.',
  stock: 'Stock right now. query: a product name, or empty for products that are low or sold out.',
  approvals: 'Suggested ad changes and AI-written replies waiting for the owner’s decision.',
  connections: 'Which services are connected and any problems with them.',
  knowledge: 'The shop’s own policies and knowledge. query: what to look for.',
  ai_usage: 'AI requests and estimated AI costs of a period. Needs from and to.'
} as const
export type LookupName = keyof typeof LOOKUPS

type Fact = AssistantSource['facts'][number]
const WAITING = { wa_baileys: 'WhatsApp', wa_cloud: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' } as const

/**
 * What the owner's assistant can look up. Read-only: there is nothing here that changes anything.
 * The business always comes from the signed-in session, never from the AI's request, and phone
 * numbers, e-mail addresses and street addresses are left out.
 */
@Injectable()
export class OwnerLookups {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AnalyticsService) private readonly analytics: AnalyticsService,
    @Inject(AnalyticsDataService) private readonly data: AnalyticsDataService,
    @Inject(AdsService) private readonly ads: AdsService,
    @Inject(RecommendationsService) private readonly recommendations: RecommendationsService,
    @Inject(KnowledgeService) private readonly knowledge: KnowledgeService,
    @Inject(AiService) private readonly ai: AiService
  ) {}

  zone(businessId: string) {
    return this.data.zone(businessId)
  }

  /** A usable period out of whatever dates the AI gave. */
  range(from: string, to: string, today: string): DateRange {
    const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
    let a = ok(from) ? from : today
    let b = ok(to) ? to : a
    if (a > b) [a, b] = [b, a]
    if (b > today) b = today
    if (a > b) a = b
    return rangeDays({ from: a, to: b }).length > 366 ? { from: addDays(b, -365), to: b } : { from: a, to: b }
  }

  async run(businessId: string, name: LookupName, args: { from: string; to: string; query: string }): Promise<AssistantSource> {
    const z = await this.zone(businessId)
    const r = this.range(args.from, args.to, z.today)
    const m = (n: number | null) => (n === null ? 'not known' : money(n, z.currency))
    const period = rangeText(r) + (r.to === z.today ? ' (today isn’t over yet)' : '')
    const q = args.query.trim().slice(0, 100)
    switch (name) {
      case 'summary': {
        const x = await this.analytics.report(businessId, r, 'month')
        return { label: 'Sales and profit', period, href: '/analytics/', facts: totals(x.totals, x.previous, m, x.completeness) }
      }
      case 'products': {
        const x = await this.analytics.report(businessId, r, 'month')
        const facts: Fact[] = x.products.slice(0, 15).map((p) => ({ label: p.title, value: `${p.units} sold, ${m(p.sales)} in sales, ${p.profit === null ? 'product cost not known' : `${m(p.profit)} left after product cost`}${p.available === null ? '' : `, ${p.available} in stock`}` }))
        return { label: 'Products sold', period, href: '/analytics/?tab=products', facts: facts.length ? facts : [{ label: 'Products sold', value: 'none in this period' }] }
      }
      case 'ads': {
        const a = await this.ads.performance(businessId, r)
        const c = (n: number | null) => (n === null ? 'not known' : money(n, a.currency))
        const t = a.totals
        const facts: Fact[] = [
          { label: 'Ad spend', value: `${c(t.spend)} (period before: ${c(a.previous.spend)}${diff(t.spend, a.previous.spend)})` },
          { label: 'Sales Meta credits to ads', value: `${c(t.conversionValue)} from ${t.conversions} purchases (period before: ${c(a.previous.conversionValue)} from ${a.previous.conversions})` },
          { label: 'Return on ad spend', value: t.roas === null ? 'not known' : `${t.roas}× (period before: ${a.previous.roas === null ? 'not known' : `${a.previous.roas}×`})` },
          { label: 'Clicks', value: `${t.clicks} clicks, ${t.ctr ?? '–'}% click rate, ${c(t.cpc)} per click, ${t.impressions} impressions, ${t.reach ?? 'unknown number of'} people reached` },
          { label: 'Cost per purchase', value: c(t.costPerConversion) },
          ...a.campaigns.slice(0, 12).map((x) => ({ label: `Campaign “${x.name}” (${x.status.replace('_', ' ')})`, value: `spent ${c(x.spend)}, ${x.conversions} purchases worth ${c(x.conversionValue)}, return ${x.roas === null ? 'not known' : `${x.roas}×`}, cost per purchase ${c(x.costPerConversion)}` })),
          ...a.unavailable.map((u) => ({ label: `Missing: ${u.metric}`, value: u.reason }))
        ]
        return { label: 'Meta Ads', period, href: '/ads/', facts }
      }
      case 'orders':
        return this.orders(businessId, r, q, period, z.tz, m)
      case 'messages': {
        // Waiting: passed to the owner, or the customer wrote last.
        const rows = await this.db.conversation.findMany({
          where: { businessId, status: 'open' },
          select: { needsHuman: true, handoverReason: true, lastInboundAt: true, draft: true, contact: { select: { name: true } }, channel: { select: { kind: true } }, messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { direction: true, text: true } } },
          orderBy: { lastInboundAt: 'asc' },
          take: 500
        })
        const waiting = rows.filter((c) => c.needsHuman || c.messages[0]?.direction === 'in')
        return {
          label: 'Conversations waiting for an answer',
          period: 'Now',
          href: '/inbox/',
          facts: [
            { label: 'Waiting for an answer', value: `${waiting.length} conversations` },
            ...waiting.slice(0, 12).map((c) => ({ label: `${c.contact.name} on ${WAITING[c.channel.kind]}`, value: `${c.lastInboundAt ? `last wrote ${ago(c.lastInboundAt)}` : 'no message yet'}${c.needsHuman ? `; needs you: ${c.handoverReason ?? 'no reason noted'}` : ''}${c.draft ? '; an AI draft is ready' : ''}${c.messages[0]?.direction === 'in' && c.messages[0].text ? `; wrote: “${withoutContacts(redact(c.messages[0].text)).slice(0, 160)}”` : ''}` }))
          ]
        }
      }
      case 'support': {
        const s = await this.analytics.support(businessId, r)
        return {
          label: 'Customer support', period, href: '/inbox/',
          facts: [
            { label: 'Customers who wrote', value: `${s.conversations} customers, ${s.incoming} messages` },
            { label: 'Answers', value: `${s.aiReplies} by AI, ${s.ownerReplies} by the owner, ${s.automatic} automatic messages` },
            { label: 'Usual time to answer', value: s.medianReplyMinutes === null ? 'not known' : `${s.medianReplyMinutes} minutes (median)` },
            { label: 'Handled by AI alone', value: s.aiResolvedPct === null ? 'not known' : `${s.aiResolvedPct}%` },
            { label: 'Passed to the owner', value: `${s.handovers}${s.reasons[0] ? `, most often: ${s.reasons[0].reason}` : ''}` },
            { label: 'Waiting for the owner now', value: String(s.waiting) }
          ]
        }
      }
      case 'stock': {
        if (!q) {
          const low = await this.analytics.lowStock(businessId, 25)
          return { label: 'Low stock', period: 'Now', href: '/', facts: low.length ? low.map((l) => ({ label: l.title, value: l.available <= 0 ? 'sold out' : `${l.available} left` })) : [{ label: 'Low stock', value: 'no product is at or below the warning level' }] }
        }
        const rows = await this.db.product.findMany({ where: { businessId, status: { not: 'archived' }, title: { contains: q } }, select: { title: true, status: true, variants: { select: { title: true, available: true, price: true } } }, take: 10 })
        return { label: `Stock of “${q}”`, period: 'Now', href: null, facts: rows.length ? rows.map((p) => ({ label: `${p.title}${p.status === 'active' ? '' : ' (not on sale)'}`, value: p.variants.slice(0, 12).map((v) => `${v.title === 'Default Title' ? '' : `${v.title}: `}${v.available === null ? 'stock not tracked' : `${v.available} in stock`} at ${m(Number(v.price))}`).join('; ') })) : [{ label: 'Products found', value: 'none with that name' }] }
      }
      case 'approvals': {
        const [ads, drafts] = await Promise.all([
          this.recommendations.list(businessId).then((l) => l.filter((a) => a.status === 'pending')),
          this.db.conversation.count({ where: { businessId, status: 'open', draft: { not: Prisma.DbNull } } })
        ])
        return { label: 'Waiting for your decision', period: 'Now', href: '/ads/', facts: [{ label: 'Suggested ad changes', value: String(ads.length) }, ...ads.slice(0, 10).map((a) => ({ label: a.title, value: a.reason })), { label: 'AI replies waiting in the inbox', value: String(drafts) }] }
      }
      case 'connections': {
        const rows = await this.db.integration.findMany({ where: { businessId }, select: { kind: true, status: true, enabled: true, lastError: true, lastSyncAt: true } })
        return { label: 'Connections', period: 'Now', href: '/settings/integrations/', facts: rows.length ? rows.map((i) => ({ label: integrationDef(i.kind as IntegrationKind).name, value: `${i.status === 'connected' ? (i.enabled ? 'connected' : 'connected but switched off') : i.status === 'error' ? 'has a problem' : 'not connected'}${i.lastError ? `: ${i.lastError}` : ''}${i.lastSyncAt ? `, last updated ${ago(i.lastSyncAt)}` : ''}` })) : [{ label: 'Connections', value: 'nothing is connected yet' }] }
      }
      case 'knowledge': {
        const found = await this.knowledge.select(businessId, q, 6_000)
        return { label: 'Your knowledge', period: null, href: '/support/?tab=knowledge', facts: found.length ? found.map((k) => ({ label: k.title, value: k.text })) : [{ label: 'Knowledge', value: 'nothing saved about this' }] }
      }
      case 'ai_usage': {
        const u = await this.ai.usage(businessId, r)
        return { label: 'AI usage', period, href: '/settings/ai/', facts: [{ label: 'Requests', value: `${u.totals.requests}, ${u.totals.failed} failed` }, { label: 'Estimated cost', value: `$${u.totals.costUsd.toFixed(2)}${u.totals.unpriced ? ` (without ${u.totals.unpriced} requests whose price isn’t known)` : ''}` }, { label: 'This month', value: `$${u.limits.spentThisMonthUsd.toFixed(2)}${u.limits.monthlyBudgetUsd === null ? ', no budget set' : ` of a $${u.limits.monthlyBudgetUsd} budget`}` }, ...u.byPurpose.map((p) => ({ label: p.label, value: `${p.requests} requests, $${p.costUsd.toFixed(2)}` }))] }
      }
    }
  }

  private async orders(businessId: string, r: DateRange, q: string, period: string, tz: string, m: (n: number | null) => string): Promise<AssistantSource> {
    const number = q.replace(/^#/, '')
    const where: Prisma.OrderWhereInput = q
      ? { businessId, isTest: false, OR: [{ number: { in: [number, `#${number}`] } }, { customerName: { contains: q } }] }
      : { businessId, isTest: false, placedAt: { gte: zonedTime(tz, r.from, '00:00'), lt: zonedTime(tz, addDays(r.to, 1), '00:00') } }
    const rows = await this.db.order.findMany({ where, select: { number: true, customerName: true, total: true, currency: true, confirmation: true, fulfillment: true, financialStatus: true, cancelledAt: true, placedAt: true }, orderBy: { placedAt: 'desc' }, take: q ? 10 : 5_000 })
    const n = (f: (o: (typeof rows)[number]) => boolean) => rows.filter(f).length
    const live = rows.filter((o) => !o.cancelledAt)
    const list = rows.slice(0, 12).map((o) => ({
      label: `Order ${o.number}${o.customerName ? ` from ${o.customerName}` : ''}`,
      value: `${money(Number(o.total), o.currency)}, ${o.cancelledAt ? 'cancelled' : `${o.fulfillment.replace(/_/g, ' ')}, ${o.financialStatus.toLowerCase().replace(/_/g, ' ')}, confirmation: ${o.confirmation.replace(/_/g, ' ')}`}, ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(o.placedAt)}`
    }))
    if (q) return { label: `Orders matching “${q}”`, period: 'Any time', href: '/orders/', facts: list.length ? list : [{ label: 'Orders found', value: 'none' }] }
    return {
      label: 'Orders', period, href: '/orders/',
      facts: [
        { label: 'Orders without cancelled ones', value: String(live.length) },
        { label: 'Total of those orders', value: m(live.reduce((s, o) => s + Number(o.total), 0)) },
        { label: 'Cancelled', value: String(rows.length - live.length) },
        { label: 'Confirmed by the customer', value: String(n((o) => !o.cancelledAt && o.confirmation === 'confirmed')) },
        { label: 'Waiting for confirmation', value: String(n((o) => !o.cancelledAt && ['pending', 'awaiting_reply'].includes(o.confirmation))) },
        { label: 'Not shipped yet', value: String(n((o) => !o.cancelledAt && o.fulfillment === 'unfulfilled')) },
        { label: 'Delivered', value: String(n((o) => o.fulfillment === 'delivered')) },
        ...list
      ]
    }
  }
}

function diff(now: number | null, before: number | null): string {
  const c = change(now, before)
  return c === null ? '' : `, ${c === 0 ? 'no change' : `${c > 0 ? 'up' : 'down'} ${Math.abs(c)}%`}`
}

function totals(t: ProfitTotals, p: ProfitTotals, m: (n: number | null) => string, c: { missing: { text: string }[]; notes: string[] }): Fact[] {
  const line = (label: string, now: number | null, before: number | null): Fact => ({ label, value: `${m(now)} (period before: ${m(before)}${diff(now, before)})` })
  const pct = (n: number | null) => (n === null ? 'not known' : `${n}%`)
  return [
    { label: 'Orders', value: `${t.orders} (period before: ${p.orders}${diff(t.orders, p.orders)}), ${t.cancelled} cancelled, ${t.returned} returned` },
    line('Sales (what customers were charged)', t.sales, p.sales),
    line('Average order', t.averageOrderValue, p.averageOrderValue),
    line('Refunds and returns', t.refunds, p.refunds),
    line('Net revenue (sales without refunds and tax)', t.netRevenue, p.netRevenue),
    line('Product costs', t.productCost, p.productCost),
    line('Gross profit', t.grossProfit, p.grossProfit),
    { label: 'Other costs', value: `shipping ${m(t.shippingCost)}, cash-on-delivery fees ${m(t.codFees)}, payment fees ${m(t.paymentFees)}, other order costs ${m(t.otherCosts)}, other expenses ${m(t.expenses)}` },
    line('Ad spend', t.adSpend, p.adSpend),
    line('Net profit (after every cost)', t.netProfit, p.netProfit),
    { label: 'Margins', value: `gross ${pct(t.grossMarginPct)}, net ${pct(t.netMarginPct)}` },
    ...(t.netProfit === null && t.netProfitAtMost !== null ? [{ label: 'Net profit can’t be calculated', value: `it is at most ${m(t.netProfitAtMost)}, because costs are missing` }] : []),
    ...c.missing.map((i) => ({ label: 'Missing', value: i.text })),
    ...c.notes.map((n) => ({ label: 'Note', value: n }))
  ]
}

function ago(d: Date): string {
  const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minutes ago`
  if (min < 48 * 60) return `${Math.round(min / 60)} hours ago`
  return `${Math.round(min / 1440)} days ago`
}

const withoutContacts = (s: string) => s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/\+?\d[\d\s().-]{7,}\d/g, '[number]')
