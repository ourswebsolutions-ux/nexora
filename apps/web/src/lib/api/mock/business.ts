/**
 * Analytics, ads figures, reports and assistant answers for the sample business, calculated from its
 * records with the same rules as the server: a cost that is needed and unknown means no profit figure.
 * Nothing here talks to an AI: texts an AI would write are fixed sentences marked "sample".
 */
import type {
  AdMetrics,
  AdsInsights,
  AiUsageReport,
  AiWriting,
  AnalyticsReport,
  AssistantMessage,
  Campaign,
  DateRange,
  Insights,
  Observation,
  Order,
  OrderCost,
  ProfitCompleteness,
  ProfitTotals,
  Report,
  ReportKind,
  ReportSection
} from '@nexora/shared'
import { dayKey, round2, type MockDb } from './seed'

export const SAMPLE_MODEL = 'sample answer, no AI was asked'

export const dayOf = (isoTs: string) => dayKey(new Date(isoTs))
export const inRange = (day: string, r: DateRange) => day >= r.from && day <= r.to
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null)
const total = <T>(rows: T[], of: (r: T) => number) => rows.reduce((s, r) => s + of(r), 0)

export function previousRange(r: DateRange): DateRange {
  const from = new Date(`${r.from}T00:00:00`)
  const days = Math.round((new Date(`${r.to}T00:00:00`).getTime() - from.getTime()) / 86400_000) + 1
  const pTo = new Date(from)
  pTo.setDate(pTo.getDate() - 1)
  const pFrom = new Date(pTo)
  pFrom.setDate(pFrom.getDate() - (days - 1))
  return { from: dayKey(pFrom), to: dayKey(pTo) }
}

export function eachDay(r: DateRange): string[] {
  const out: string[] = []
  for (let d = new Date(`${r.from}T00:00:00`); dayKey(d) <= r.to; d.setDate(d.getDate() + 1)) out.push(dayKey(d))
  return out
}

const connected = (d: MockDb, kind: string) => d.integrations.some((i) => i.kind === kind && i.status === 'connected' && i.enabled)

/* ---------------------------------------------------------------- profit ---- */

function expenseOn(e: MockDb['expenses'][number], day: string): number {
  if (day < e.startsOn || (e.endsOn && day > e.endsOn)) return 0
  if (e.repeats === 'once') return day === e.startsOn ? e.amount : 0
  const [y, m] = day.split('-').map(Number) as [number, number]
  return e.amount / new Date(y, m, 0).getDate()
}

const share = (c: OrderCost | null, amount: number) => (c ? c.perOrder + (c.percent / 100) * amount : 0)
const costOf = (d: MockDb, title: string): number | null => {
  const p = d.products.find((x) => x.title === title)
  return p?.cost ?? p?.ownerCost ?? null
}

export interface Period {
  totals: ProfitTotals
  completeness: ProfitCompleteness
  products: AnalyticsReport['products']
  live: Order[]
}

export function period(d: MockDb, r: DateRange): Period {
  const orders = d.orders.filter((o) => inRange(dayOf(o.createdAt), r))
  const live = orders.filter((o) => o.confirmation !== 'cancelled')
  const back = (o: Order) => o.fulfillment === 'returned'
  const sales = total(live, (o) => o.total)
  const refunds = total(live.filter(back), (o) => o.total)
  let productCost = 0
  const unknown = new Map<string, number>()
  const lines = new Map<string, { units: number; sales: number }>()
  for (const o of live.filter((x) => !back(x)))
    for (const i of o.items) {
      const cost = costOf(d, i.title)
      if (cost === null) unknown.set(i.title, (unknown.get(i.title) ?? 0) + i.quantity)
      else productCost += cost * i.quantity
      const l = lines.get(i.title) ?? { units: 0, sales: 0 }
      l.units += i.quantity
      l.sales += i.price * i.quantity
      lines.set(i.title, l)
    }
  const cod = (o: Order) => o.paymentMethod === 'cod'
  const shipping = total(live, (o) => share(d.costs.shipping, o.total))
  const codFees = total(live.filter((o) => cod(o) && !back(o)), (o) => share(d.costs.codFee, o.total))
  const paymentFees = total(live.filter((o) => !cod(o)), (o) => share(d.costs.paymentFee, o.total))
  const otherCosts = total(live, (o) => share(d.costs.other, o.total))
  const ads = d.insights.filter((i) => inRange(i.date, r))
  const spend = total(ads, (i) => i.spend)
  const expenses = total(eachDay(r), (day) => total(d.expenses, (e) => expenseOn(e, day)))

  const missing: ProfitCompleteness['missing'] = []
  if (unknown.size) {
    const names = [...unknown.keys()]
    missing.push({ key: 'product_cost', text: `The cost of ${names.slice(0, 2).map((n) => `“${n}”`).join(' and ')}${names.length > 2 ? ` and ${names.length - 2} more` : ''} is missing (${total([...unknown.values()], (n) => n)} units sold).`, href: '/analytics/?tab=costs' })
  }
  if (live.length && !d.costs.shipping) missing.push({ key: 'shipping_cost', text: 'You haven’t entered what shipping an order costs you. Enter 0 if it costs nothing.', href: '/analytics/?tab=costs' })
  const notes: string[] = []
  if (live.some((o) => !cod(o)) && !d.costs.paymentFee) notes.push('No online payment fee is entered; it counts as zero.')
  if (live.some(cod) && !d.costs.codFee) notes.push('No cash-on-delivery fee is entered; it counts as zero.')
  if (live.some((o) => cod(o) && o.fulfillment !== 'delivered' && !back(o))) notes.push('Includes cash-on-delivery orders that haven’t been paid yet.')

  const net = sales - refunds
  const gross = unknown.size ? null : net - productCost
  const rest = shipping + codFees + paymentFees + otherCosts + spend + expenses
  const profit = gross === null || missing.length ? null : gross - rest
  const maybe = (n: number | null) => (n === null ? null : round2(n))
  return {
    live,
    totals: {
      sales: round2(sales),
      refunds: round2(refunds),
      tax: 0,
      netRevenue: round2(net),
      orders: live.length,
      confirmed: live.filter((o) => o.confirmation === 'confirmed').length,
      cancelled: orders.length - live.length,
      returned: live.filter(back).length,
      productCost: round2(productCost),
      grossProfit: maybe(gross),
      shippingCost: d.costs.shipping ? round2(shipping) : null,
      codFees: round2(codFees),
      paymentFees: round2(paymentFees),
      otherCosts: round2(otherCosts),
      adSpend: round2(spend),
      expenses: round2(expenses),
      netProfit: maybe(profit),
      netProfitAtMost: profit === null ? round2(net - productCost - rest) : null,
      grossMarginPct: gross === null ? null : pct(gross, net),
      netMarginPct: profit === null ? null : pct(profit, net),
      averageOrderValue: live.length ? round2(sales / live.length) : null,
      roas: spend ? round2(total(ads, (i) => i.revenue) / spend) : null
    },
    completeness: { status: missing.length ? 'incomplete' : notes.length ? 'estimated' : 'complete', missing, notes },
    products: [...lines]
      .map(([title, l]) => {
        const p = d.products.find((x) => x.title === title)
        const unit = costOf(d, title)
        const cost = unit === null ? null : round2(unit * l.units)
        const left = cost === null ? null : round2(l.sales - cost)
        return { id: p?.id ?? title, title, units: l.units, sales: round2(l.sales), cost, profit: left, marginPct: left === null ? null : pct(left, l.sales), available: p?.available ?? null }
      })
      .sort((a, b) => b.sales - a.sales)
  }
}

function buckets(r: DateRange, g: 'day' | 'week' | 'month'): DateRange[] {
  const out: DateRange[] = []
  for (const day of eachDay(r)) {
    const first = g === 'day' || (g === 'week' && new Date(`${day}T00:00:00`).getDay() === 1) || (g === 'month' && day.endsWith('-01'))
    if (!out.length || first) out.push({ from: day, to: day })
    else out[out.length - 1]!.to = day
  }
  return out
}

export function analytics(d: MockDb, r: DateRange, granularity: 'day' | 'week' | 'month'): AnalyticsReport {
  const now = period(d, r)
  const clicks = total(d.insights.filter((i) => inRange(i.date, r)), (i) => i.clicks)
  const purchases = total(d.insights.filter((i) => inRange(i.date, r)), (i) => i.purchases)
  const byCategory = new Map<string, number>()
  for (const day of eachDay(r)) for (const e of d.expenses) byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + expenseOn(e, day))
  return {
    range: r,
    granularity,
    sources: { shopify: connected(d, 'shopify'), meta: connected(d, 'meta_ads') },
    totals: now.totals,
    previous: period(d, previousRange(r)).totals,
    completeness: now.completeness,
    conversion: [
      { key: 'confirmation', label: 'Orders confirmed', value: pct(now.totals.confirmed, now.totals.orders), reason: now.totals.orders ? null : 'There were no orders.' },
      { key: 'ads', label: 'Ad clicks that became a sale', value: pct(purchases, clicks), reason: clicks ? null : 'Meta reported no clicks.' },
      { key: 'visits', label: 'Store visits that became an order', value: null, reason: 'Shopify doesn’t share visitor numbers with NEXORA.' }
    ],
    series: buckets(r, granularity).map((b) => {
      const t = period(d, b).totals
      return { period: b.from, orders: t.orders, sales: t.sales, netRevenue: t.netRevenue, adSpend: t.adSpend, netProfit: t.netProfit }
    }),
    products: now.products,
    expenses: [...byCategory].filter(([, n]) => n > 0).map(([category, n]) => ({ category, amount: round2(n) })),
    campaigns: d.campaigns
      .map((c) => ({ id: c.id, name: c.name, m: adMetrics(d, r, c.id) }))
      .filter((c) => c.m.spend > 0)
      .map(({ id, name, m }) => ({ id, name, spend: m.spend, revenue: m.conversionValue, roas: m.roas, purchases: m.conversions }))
      .sort((a, b) => b.spend - a.spend)
  }
}

/* ------------------------------------------------------------------- ads ---- */

export function adMetrics(d: MockDb, r: DateRange, campaignId?: string): AdMetrics {
  const ins = d.insights.filter((i) => inRange(i.date, r) && (!campaignId || i.campaignId === campaignId))
  const spend = round2(total(ins, (i) => i.spend))
  const impressions = total(ins, (i) => i.impressions)
  const clicks = total(ins, (i) => i.clicks)
  const conversions = total(ins, (i) => i.purchases)
  const value = round2(total(ins, (i) => i.revenue))
  return {
    spend,
    impressions,
    // Only Meta can count each person once, so sample data has no figure for it.
    reach: null,
    frequency: null,
    clicks,
    ctr: impressions ? round2((clicks / impressions) * 100) : null,
    cpc: clicks ? round2(spend / clicks) : null,
    cpm: impressions ? round2((spend / impressions) * 1000) : null,
    conversions,
    costPerConversion: conversions ? round2(spend / conversions) : null,
    conversionValue: value,
    roas: spend ? round2(value / spend) : null
  }
}

export function campaignRow(d: MockDb, c: MockDb['campaigns'][number], r: DateRange): Campaign {
  const m = adMetrics(d, r, c.id)
  return { id: c.id, name: c.name, objective: c.objective, status: c.status, dailyBudget: c.dailyBudget, spend: m.spend, impressions: m.impressions, clicks: m.clicks, ctr: m.ctr, cpc: m.cpc, purchases: m.conversions, revenue: m.conversionValue, roas: m.roas, startedAt: c.startedAt, endsAt: c.endsAt, budgetLevel: 'campaign', statusDetail: null }
}

export function adsInsights(d: MockDb, range: DateRange): AdsInsights {
  const before = previousRange(range)
  return {
    range,
    currency: d.business.currency,
    lastSyncAt: d.integrations.find((i) => i.kind === 'meta_ads')?.lastSyncAt ?? null,
    totals: adMetrics(d, range),
    previous: adMetrics(d, before),
    series: eachDay(range).map((date) => {
      const m = adMetrics(d, { from: date, to: date })
      return { date, spend: m.spend, impressions: m.impressions, clicks: m.clicks, conversions: m.conversions, conversionValue: m.conversionValue }
    }),
    campaigns: d.campaigns
      .map((c) => {
        const p = adMetrics(d, before, c.id)
        return { ...adMetrics(d, range, c.id), id: c.id, name: c.name, status: c.status, previousSpend: p.spend, previousRoas: p.roas }
      })
      .filter((c) => c.spend > 0 || c.previousSpend > 0)
      .sort((a, b) => b.spend - a.spend),
    unavailable: [{ metric: 'Reach and frequency', reason: 'Only Meta can count each person once. Sample data has no such figure.' }]
  }
}

/* -------------------------------------------------------------- insights ---- */

const money = (d: MockDb, n: number) => new Intl.NumberFormat('en', { style: 'currency', currency: d.business.currency }).format(n)

export function observe(d: MockDb, range: DateRange): Observation[] {
  const now = analytics(d, range, 'day')
  const t = now.totals
  const p = now.previous
  const out: Omit<Observation, 'id'>[] = []
  const diff = p.sales ? Math.round(((t.sales - p.sales) / p.sales) * 100) : null
  out.push({ kind: 'sales', tone: diff === null || Math.abs(diff) < 10 ? 'neutral' : diff > 0 ? 'success' : 'warning', title: diff === null ? `Sales were ${money(d, t.sales)}` : `Sales are ${diff >= 0 ? 'up' : 'down'} ${Math.abs(diff)}%`, detail: `${money(d, t.sales)} from ${t.orders} orders, ${money(d, p.sales)} in the period before.`, href: '/orders/' })
  if (t.netProfit !== null) out.push({ kind: 'profit', tone: t.netProfit >= 0 ? 'success' : 'danger', title: `Net profit was ${money(d, t.netProfit)}`, detail: `That is ${t.netMarginPct ?? 0}% of net revenue, after every cost NEXORA knows.`, href: '/analytics/' })
  const best = now.products[0]
  if (best) out.push({ kind: 'product', tone: 'success', title: `“${best.title}” sold best`, detail: `${best.units} sold for ${money(d, best.sales)}.`, href: '/analytics/?tab=products' })
  const weak = now.campaigns.filter((c) => c.spend > 20 && (c.roas ?? 0) < 1).sort((a, b) => (a.roas ?? 0) - (b.roas ?? 0))[0]
  if (weak) out.push({ kind: 'campaign', tone: 'warning', title: `“${weak.name}” costs more than it brings in`, detail: `Spent ${money(d, weak.spend)} for ${money(d, weak.revenue)} in sales reported by Meta.`, href: '/ads/' })
  for (const x of d.products.filter((y) => y.available <= 5).slice(0, 3)) out.push({ kind: 'inventory', tone: 'warning', title: `${x.title} is almost sold out`, detail: `${x.available} left in stock.`, href: '/analytics/?tab=products' })
  const waiting = d.conversations.filter((c) => c.status === 'open' && c.needsHuman).length
  if (waiting) out.push({ kind: 'support', tone: 'warning', title: `${waiting} ${waiting === 1 ? 'customer is' : 'customers are'} waiting for you`, detail: 'The AI passed these conversations to you.', href: '/inbox/?view=needs_human' })
  for (const m of now.completeness.missing) out.push({ kind: 'missing', tone: 'warning', title: 'Profit can’t be calculated yet', detail: m.text, href: m.href })
  return out.map((o, i) => ({ id: `o${i + 1}`, ...o }))
}

export function writing(d: MockDb, observations: Observation[]): AiWriting {
  if (!connected(d, 'openai') && !connected(d, 'gemini') && !connected(d, 'claude')) return { summary: null, suggestions: [], model: null, unavailable: 'Connect an AI provider in Integrations to get a summary and suggestions.' }
  const pick = (kind: Observation['kind']) => observations.find((o) => o.kind === kind)
  const suggestions: AiWriting['suggestions'] = []
  const low = pick('inventory')
  const weak = pick('campaign')
  if (low) suggestions.push({ title: 'Reorder before you run out', detail: `${low.title}. Order new stock, or pause ads for it until it is back.`, basedOn: [low.id], href: low.href })
  if (weak) suggestions.push({ title: 'Look at the weakest campaign first', detail: 'Try a new photo or a smaller audience, or pause it and move the budget to one that sells.', basedOn: [weak.id], href: weak.href })
  return { summary: `Sample text: ${observations.slice(0, 3).map((o) => o.title).join('. ')}.`, suggestions, model: SAMPLE_MODEL, unavailable: null }
}

export function insights(d: MockDb, range: DateRange): Insights {
  const observations = observe(d, range)
  return { id: `ins_${Date.now()}`, range, createdAt: new Date().toISOString(), observations, ai: writing(d, observations) }
}

/* --------------------------------------------------------------- reports ---- */

const TITLES: Record<ReportKind, string> = { daily: 'Daily report', weekly: 'Weekly report', monthly: 'Monthly report', sales: 'Sales report', advertising: 'Advertising report', profit: 'Profit report', support: 'Customer support report' }

function sections(d: MockDb, kind: ReportKind, range: DateRange): ReportSection[] {
  const a = analytics(d, range, 'day')
  const t = a.totals
  const p = a.previous
  type Figure = ReportSection['figures'][number]
  const fig = (label: string, type: Figure['type'], value: Figure['value'], previous: Figure['value'] = null, note: string | null = null): Figure => ({ label, type, value, previous, note })
  const minus = (n: number | null) => (n ? -n : n)
  const sales: ReportSection = { title: 'Sales', figures: [fig('Sales', 'money', t.sales, p.sales), fig('Orders', 'number', t.orders, p.orders), fig('Average order', 'money', t.averageOrderValue, p.averageOrderValue), fig('Refunds and returns', 'money', t.refunds, p.refunds)], table: null, note: null }
  const profit: ReportSection = {
    title: 'Profit',
    figures: [fig('Net revenue', 'money', t.netRevenue, p.netRevenue), fig('Gross profit', 'money', t.grossProfit, p.grossProfit, t.grossProfit === null ? 'Not calculated: costs are missing' : null), fig('Net profit', 'money', t.netProfit, p.netProfit, t.netProfit === null ? 'Not calculated: costs are missing' : null)],
    table: {
      columns: [{ label: 'From sales to net profit', type: 'text' }, { label: 'This period', type: 'money' }],
      rows: [['Sales', t.sales], ['Refunds and returns', minus(t.refunds)], ['Net revenue', t.netRevenue], ['Product costs', minus(t.productCost)], ['Gross profit', t.grossProfit], ['Shipping', minus(t.shippingCost)], ['Cash-on-delivery fees', minus(t.codFees)], ['Payment fees', minus(t.paymentFees)], ['Ads', minus(t.adSpend)], ['Other expenses', minus(t.expenses)], ['Net profit', t.netProfit]]
    },
    note: a.completeness.notes.join(' ') || null
  }
  const products: ReportSection = {
    title: 'Products',
    figures: [],
    table: { columns: [{ label: 'Product', type: 'text' }, { label: 'Units', type: 'number' }, { label: 'Sales', type: 'money' }, { label: 'Product cost', type: 'money' }, { label: 'Left after cost', type: 'money' }], rows: a.products.slice(0, 20).map((x) => [x.title, x.units, x.sales, x.cost, x.profit]) },
    note: null
  }
  const ad = adsInsights(d, range)
  const ads: ReportSection = {
    title: 'Meta Ads',
    figures: [fig('Spend', 'money', ad.totals.spend, ad.previous.spend), fig('Return on ad spend', 'ratio', ad.totals.roas, ad.previous.roas), fig('Purchases', 'number', ad.totals.conversions, ad.previous.conversions), fig('Click rate', 'percent', ad.totals.ctr, ad.previous.ctr)],
    table: { columns: [{ label: 'Campaign', type: 'text' }, { label: 'Spend', type: 'money' }, { label: 'Purchases', type: 'number' }, { label: 'Return', type: 'ratio' }], rows: ad.campaigns.map((c) => [c.name, c.spend, c.conversions, c.roas]) },
    note: null
  }
  const msgs = Object.values(d.messages).flat().filter((m) => inRange(dayOf(m.at), range))
  const count = (author: string) => msgs.filter((m) => m.author === author).length
  const support: ReportSection = { title: 'Customer support', figures: [fig('Messages received', 'number', count('customer')), fig('Answered by AI', 'number', count('ai')), fig('Answered by you', 'number', count('owner')), fig('Waiting for you now', 'number', d.conversations.filter((c) => c.status === 'open' && c.needsHuman).length)], table: null, note: null }
  const all: Record<ReportKind, ReportSection[]> = { daily: [sales, profit, ads, support], weekly: [sales, profit, products, ads, support], monthly: [sales, profit, products, ads, support], sales: [sales, products], advertising: [ads], profit: [profit, products], support: [support] }
  return all[kind]
}

export function report(d: MockDb, kind: ReportKind, range: DateRange): Report {
  const observations = observe(d, range)
  const name = range.from === range.to ? range.from : `${range.from} to ${range.to}`
  return { id: `rep_${Date.now()}`, kind, title: `${TITLES[kind]}, ${name}`, range, createdAt: new Date().toISOString(), createdBy: 'owner', currency: d.business.currency, sections: sections(d, kind, range), observations, missing: period(d, range).completeness.missing, ai: writing(d, observations) }
}

/* -------------------------------------------------------------- AI usage ---- */

export function usage(d: MockDb, range: DateRange): AiUsageReport {
  const log = d.aiLog.filter((l) => inRange(dayOf(l.at), range))
  const ok = log.filter((l) => l.ok)
  const today = dayKey(new Date())
  const cost = (rows: typeof log) => total(rows, (l) => l.costUsd ?? 0)
  const group = (key: 'purpose' | 'model') =>
    [...new Set(ok.map((l) => l[key]))]
      .map((k) => {
        const rows = ok.filter((l) => l[key] === k)
        return { key: k, label: key === 'purpose' ? (PURPOSES[k] ?? k) : k, requests: rows.length, tokens: total(rows, (l) => l.inputTokens + l.outputTokens), costUsd: cost(rows) }
      })
      .sort((a, b) => b.costUsd - a.costUsd)
  return {
    range,
    totals: { requests: log.length, failed: log.length - ok.length, inputTokens: total(ok, (l) => l.inputTokens), outputTokens: total(ok, (l) => l.outputTokens), costUsd: cost(ok), unpriced: ok.filter((l) => l.costUsd === null).length },
    limits: { requestsToday: d.aiLog.filter((l) => dayOf(l.at) === today).length, requestsPerDay: d.support.limits.requestsPerDay, spentThisMonthUsd: cost(d.aiLog.filter((l) => dayOf(l.at).startsWith(today.slice(0, 7)))), monthlyBudgetUsd: d.support.limits.monthlyBudgetUsd },
    series: eachDay(range).map((date) => {
      const rows = log.filter((l) => dayOf(l.at) === date)
      return { date, requests: rows.length, costUsd: cost(rows) }
    }),
    byPurpose: group('purpose'),
    byModel: group('model'),
    recent: [...log].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50)
  }
}
const PURPOSES: Record<string, string> = { support_reply: 'Customer replies', support_test: 'Test questions', assistant: 'Business assistant', insights: 'Insights', report: 'Reports', ad_copy: 'Ad text', address: 'Reading addresses', check: 'Connection checks' }

/* ------------------------------------------------------------- assistant ---- */

/** Answers the common questions straight from the records; says so when it can't. */
export function answer(d: MockDb, question: string): Pick<AssistantMessage, 'text' | 'sources' | 'verified' | 'unverified' | 'suggestions' | 'model'> {
  const q = question.toLowerCase()
  const today = dayKey(new Date())
  const start = new Date()
  let range: DateRange = { from: today, to: today }
  let when = 'today'
  if (q.includes('week')) (start.setDate(start.getDate() - ((start.getDay() + 6) % 7)), (range = { from: dayKey(start), to: today }), (when = 'this week'))
  else if (q.includes('month')) (range = { from: `${today.slice(0, 7)}-01`, to: today }), (when = 'this month')
  const t = period(d, range).totals
  const done = (text: string, label: string, facts: [string, string][], href: string, suggestions: string[]) => ({ text, sources: [{ label, period: when, facts: facts.map(([l, value]) => ({ label: l, value })), href }], verified: true, unverified: [], suggestions, model: SAMPLE_MODEL })

  if (/unanswered|waiting|message/.test(q)) {
    const waiting = d.conversations.filter((c) => c.status === 'open' && c.needsHuman)
    when = 'now'
    return done(waiting.length ? `${waiting.length} conversations need you: ${waiting.map((c) => c.contact.name).join(', ')}.` : 'Nobody is waiting for you.', 'Customer messages', waiting.map((c) => [c.contact.name, c.lastMessage.text]), '/inbox/?view=needs_human', ['How many orders did I get today?'])
  }
  if (/profit/.test(q)) {
    if (t.netProfit === null) return done(`I can’t give you a net profit for ${when} yet, because some costs are missing. Sales were ${money(d, t.sales)}. Add the missing costs and I can work it out.`, 'Sales and profit', [['Sales', money(d, t.sales)], ['Net profit', 'not calculated'], ...period(d, range).completeness.missing.map((m): [string, string] => ['Missing', m.text])], '/analytics/?tab=costs', ['What did ads cost this week?'])
    return done(`Your net profit ${when} is ${money(d, t.netProfit)}, from ${money(d, t.sales)} in sales.`, 'Sales and profit', [['Sales', money(d, t.sales)], ['Net profit', money(d, t.netProfit)]], '/analytics/', ['What did ads cost this week?'])
  }
  if (/ad\b|ads|campaign/.test(q)) {
    const m = adMetrics(d, range)
    return done(`You spent ${money(d, m.spend)} on ads ${when}. Meta reports ${m.conversions} purchases worth ${money(d, m.conversionValue)}.`, 'Meta Ads', [['Spend', money(d, m.spend)], ['Purchases', String(m.conversions)], ['Sales from ads', money(d, m.conversionValue)]], '/analytics/?tab=ads', ['What was my profit this week?'])
  }
  if (/product|sell|best/.test(q)) {
    const best = period(d, range).products[0]
    return best ? done(`${best.title} sells best ${when}: ${best.units} sold for ${money(d, best.sales)}.`, 'Product sales', [[best.title, `${best.units} sold, ${money(d, best.sales)}`]], '/analytics/?tab=products', ['How many orders did I get today?']) : done(`Nothing was sold ${when} yet.`, 'Product sales', [], '/analytics/?tab=products', [])
  }
  if (/order|sale|revenue/.test(q)) return done(`You got ${t.orders} orders ${when}, worth ${money(d, t.sales)}.`, 'Sales and profit', [['Orders', String(t.orders)], ['Sales', money(d, t.sales)]], '/orders/', ['What is my best product this month?'])
  return { text: 'Sample mode can only answer questions about orders, profit, products, ads and customer messages. With the NEXORA server, the assistant reads your own records.', sources: [], verified: null, unverified: [], suggestions: ['How many orders did I get today?', 'What was my profit this week?'], model: SAMPLE_MODEL }
}
