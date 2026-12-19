import type { AnalyticsReport, DashboardSummary, Observation, ProfitTotals } from '@nexora/shared'
import { money } from '../automations/conditions'
import type { SupportStats } from './analytics.service'
import { median } from './stats'

export interface ObserveInput {
  now: AnalyticsReport
  /** The same-length period before, in full (products and campaigns too). */
  before: AnalyticsReport
  currency: string
  /** Business day today. */
  today: string
  days: number
  lowStock: DashboardSummary['inventoryAlerts']
  support: SupportStats
}

type Kind = Observation['kind']
type Tone = Observation['tone']

/** Percentage change, whole numbers; null when there is nothing to compare with. */
export function change(now: number | null, before: number | null): number | null {
  if (now === null || before === null || before === 0) return null
  return Math.round(((now - before) / Math.abs(before)) * 100)
}

const LIMIT = 14

/**
 * What stands out in a period, found by fixed rules from the records. No AI takes part: these are
 * the facts AI suggestions have to refer to, and they are shown even when no AI is connected.
 */
export function observe(x: ObserveInput): Observation[] {
  const out: Observation[] = []
  const add = (kind: Kind, tone: Tone, title: string, detail: string, href: string | null) => out.push({ id: `o${out.length + 1}`, kind, tone, title, detail, href })
  const m = (n: number) => money(n, x.currency)
  const t = x.now.totals
  const p = x.before.totals
  const partial = x.now.range.to >= x.today ? ' Today isn’t over yet.' : ''
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

  if (!t.orders && !p.orders && !x.now.campaigns.length) {
    const store = x.now.completeness.missing.find((i) => i.key === 'store')
    if (store) add('missing', 'info', 'No store data yet', store.text, store.href)
    else add('sales', 'info', 'No orders in this period', `There were none in the same time before it either.${partial}`, '/orders/')
  } else {
    sales()
    profit()
    products()
    campaigns()
  }
  inventory()
  support()
  for (const i of x.now.completeness.missing) if (i.key !== 'store') add('missing', 'warning', 'Profit can’t be calculated yet', i.text, i.href)
  return out.slice(0, LIMIT).map((o, i) => ({ ...o, id: `o${i + 1}` }))

  function sales() {
    const c = change(t.sales, p.sales)
    const orders = `${n(t.orders, 'order')}, ${p.orders} in the period before.`
    const average = t.averageOrderValue === null ? '' : ` An average order is ${m(t.averageOrderValue)}${p.averageOrderValue === null ? '' : `, it was ${m(p.averageOrderValue)}`}.`
    if (c === null) add('sales', t.sales > 0 ? 'success' : 'info', `Sales were ${m(t.sales)}`, `${orders}${average}${partial}`, '/orders/')
    else if (Math.abs(c) < 5) add('sales', 'neutral', `Sales stayed about the same at ${m(t.sales)}`, `${m(p.sales)} in the period before. ${orders}${average}${partial}`, '/orders/')
    else {
      const byOrders = Math.abs(t.orders - p.orders) * (p.averageOrderValue ?? 0)
      const byValue = Math.abs((t.averageOrderValue ?? 0) - (p.averageOrderValue ?? 0)) * t.orders
      const why = byOrders >= byValue ? ` Mostly because there were ${c > 0 ? 'more' : 'fewer'} orders.` : ` Mostly because customers spent ${c > 0 ? 'more' : 'less'} per order.`
      add('sales', c > 0 ? 'success' : 'warning', `Sales ${c > 0 ? 'rose' : 'fell'} ${Math.abs(c)}% to ${m(t.sales)}`, `${m(p.sales)} in the period before. ${orders}${average}${t.orders && p.orders ? why : ''}${partial}`, '/analytics/')
    }
    const all = t.orders + t.cancelled
    const share = all ? Math.round((t.cancelled / all) * 100) : 0
    if (t.cancelled >= 3 && share >= 15) add('sales', 'warning', `${share}% of orders were cancelled`, `${t.cancelled} of ${all} orders.`, '/orders/')
    const back = t.orders ? Math.round((t.returned / t.orders) * 100) : 0
    if (t.returned >= 3 && back >= 10) add('sales', 'warning', `${back}% of orders came back`, `${t.returned} of ${t.orders} orders were returned or fully refunded.`, '/orders/')
  }

  function profit() {
    if (t.netProfit === null) return
    const why = p.netProfit === null ? '' : ` ${m(p.netProfit)} in the period before. ${reasons(t, p, m)}`
    const margin = t.netMarginPct === null ? '' : ` That is ${t.netMarginPct}% of net revenue.`
    const note = x.now.completeness.notes.length ? ` ${x.now.completeness.notes[0]}` : ''
    add('profit', t.netProfit < 0 ? 'danger' : p.netProfit !== null && t.netProfit < p.netProfit ? 'warning' : 'success', t.netProfit < 0 ? `You lost ${m(-t.netProfit)}` : `Net profit was ${m(t.netProfit)}`, `${margin}${why}${note}${partial}`.trim(), '/analytics/')
  }

  function products() {
    const list = x.now.products.filter((i) => i.units > 0)
    const best = [...list].sort((a, b) => b.sales - a.sales)[0]
    if (best) add('product', 'success', `${best.title} sold best`, `${n(best.units, 'unit')} for ${m(best.sales)}${best.profit === null ? '' : `, ${m(best.profit)} left after its product cost`}.`, '/analytics/?tab=products')
    const loss = list.filter((i) => i.profit !== null && i.profit < 0).sort((a, b) => a.profit! - b.profit!)[0]
    if (loss) add('product', 'danger', `${loss.title} costs more than it brings in`, `${n(loss.units, 'unit')} sold for ${m(loss.sales)} after discounts and tax; they cost ${m(loss.cost!)}.`, '/analytics/?tab=products')
    const before = new Map(x.before.products.map((i) => [i.id, i]))
    const moved = list.map((i) => ({ i, b: before.get(i.id) })).filter((r) => r.b && r.b.units + r.i.units >= 6)
    const up = moved.filter((r) => r.i.units >= r.b!.units * 1.5 && r.i.id !== best?.id).sort((a, b) => b.i.units - b.b!.units - (a.i.units - a.b!.units))[0]
    if (up) add('product', 'success', `${up.i.title} is selling faster`, `${n(up.i.units, 'unit')}, ${up.b!.units} in the period before.`, '/analytics/?tab=products')
    const now = new Map(list.map((i) => [i.id, i.units]))
    const down = x.before.products.filter((b) => b.units >= 5 && (now.get(b.id) ?? 0) <= b.units / 2).sort((a, b) => b.units - (now.get(b.id) ?? 0) - (a.units - (now.get(a.id) ?? 0)))[0]
    if (down && !partial) add('product', 'warning', `${down.title} is selling less`, `${n(now.get(down.id) ?? 0, 'unit')}, ${down.units} in the period before.`, '/analytics/?tab=products')
  }

  function campaigns() {
    const list = x.now.campaigns.filter((c) => c.spend > 0)
    const total = list.reduce((s, c) => s + c.spend, 0)
    if (!total) return
    // Selling at this return only pays for the goods and the ad itself.
    const margin = t.grossMarginPct !== null && t.grossMarginPct > 0 ? t.grossMarginPct : null
    const even = margin === null ? 1 : Math.round((100 / margin) * 100) / 100
    const evenText = margin === null ? 'Below 1× an ad costs more than it sells.' : `With your gross margin of ${margin}%, ads need a return of about ${even}× to pay for themselves.`
    const worth = list.filter((c) => c.spend >= total * 0.1)
    const good = worth.filter((c) => c.roas !== null && c.roas >= even && c.purchases > 0).sort((a, b) => b.roas! - a.roas!)[0]
    if (good) add('campaign', 'success', `“${good.name}” brings the best return`, `${m(good.revenue)} in sales from ${m(good.spend)}: a return of ${good.roas}×, ${n(good.purchases, 'sale')} reported by Meta.`, '/ads/')
    for (const c of worth.filter((c) => c.purchases === 0).sort((a, b) => b.spend - a.spend).slice(0, 2)) add('campaign', 'danger', `“${c.name}” spent ${m(c.spend)} without a sale`, 'Meta reports no purchases for it in this period. Check that your pixel reports purchases before judging it.', '/ads/')
    for (const c of worth.filter((c) => c.purchases > 0 && c.roas !== null && c.roas < even).sort((a, b) => b.spend - a.spend).slice(0, 2)) add('campaign', 'warning', `“${c.name}” isn’t paying for itself`, `${m(c.revenue)} in sales from ${m(c.spend)}: a return of ${c.roas}×. ${evenText}`, '/ads/')

    const days = x.now.granularity === 'day' ? x.now.series.filter((s) => s.period < x.today && (s.adSpend ?? 0) > 0) : []
    const usual = median(days.map((d) => d.adSpend!))
    const peak = [...days].sort((a, b) => b.adSpend! - a.adSpend!)[0]
    if (days.length >= 5 && usual && peak && peak.adSpend! >= usual * 2) add('spend', 'warning', `Unusually high ad spend on ${peak.period}`, `${m(peak.adSpend!)} that day; a usual day is ${m(usual)}.`, '/ads/')
    const c = change(t.adSpend, p.adSpend)
    if (c !== null && Math.abs(c) >= 30) add('spend', c > 0 && (t.roas ?? 0) < (p.roas ?? 0) ? 'warning' : 'info', `Ad spend ${c > 0 ? 'rose' : 'fell'} ${Math.abs(c)}%`, `${m(t.adSpend!)}, ${m(p.adSpend!)} in the period before. The return is ${t.roas ?? '–'}×, it was ${p.roas ?? '–'}×.`, '/ads/')
  }

  function inventory() {
    const sold = new Map(x.now.products.map((i) => [i.id, i.units]))
    const ranked = x.lowStock.map((s) => ({ s, units: sold.get(s.productId) ?? 0 })).sort((a, b) => b.units - a.units)
    for (const { s, units } of ranked.slice(0, 3)) {
      const left = units && s.available > 0 ? Math.floor(s.available / (units / x.days)) : null
      add('inventory', s.available <= 0 ? 'danger' : 'warning', s.available <= 0 ? `${s.title} is sold out` : `Only ${s.available} left of ${s.title}`, units ? `${n(units, 'unit')} of this product sold in this period.${left === null ? '' : left < 1 ? ' At that pace it sells out within a day.' : ` At that pace it lasts about ${n(left, 'day')}.`}` : 'None sold in this period.', '/orders/')
    }
    if (ranked.length > 3) add('inventory', 'warning', `${ranked.length - 3} more products are low on stock`, ranked.slice(3, 8).map(({ s }) => `${s.title}: ${Math.max(0, s.available)}`).join(', '), '/orders/')
  }

  function support() {
    const s = x.support
    if (s.waiting) add('support', 'warning', `${n(s.waiting, 'conversation')} ${s.waiting === 1 ? 'waits' : 'wait'} for you`, s.reasons[0] ? `Most common reason in this period: ${s.reasons[0].reason}` : 'A person needs to answer.', '/inbox/')
    if (s.aiReplies && s.aiResolvedPct !== null) add('support', 'info', `AI handled ${s.aiResolvedPct}% of its conversations alone`, `${n(s.aiReplies, 'AI reply', 'AI replies')}, ${n(s.handovers, 'conversation')} passed to you.`, '/inbox/')
  }
}

/** The parts that moved profit most, largest first. */
function reasons(t: ProfitTotals, p: ProfitTotals, m: (n: number) => string): string {
  const parts: [string, number][] = [
    ['net revenue', t.netRevenue - p.netRevenue],
    ['product costs', -(t.productCost - p.productCost)],
    ['shipping', -((t.shippingCost ?? 0) - (p.shippingCost ?? 0))],
    ['fees', -(t.codFees + t.paymentFees + t.otherCosts - p.codFees - p.paymentFees - p.otherCosts)],
    ['ad costs', -((t.adSpend ?? 0) - (p.adSpend ?? 0))],
    ['other expenses', -(t.expenses - p.expenses)]
  ]
  const top = parts.filter(([, d]) => Math.abs(d) >= 0.01).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3)
  return top.length ? `Effect on profit: ${top.map(([name, d]) => `${name} ${d > 0 ? '+' : '−'}${m(Math.abs(d))}`).join(', ')}.` : ''
}
