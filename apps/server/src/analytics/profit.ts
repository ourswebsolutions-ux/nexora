import type { CostSettings, MissingInfo, OrderCost, ProfitCompleteness, ProfitTotals } from '@nexora/shared'

/**
 * Profit, calculated from records only. Nothing is estimated silently: a cost that is needed and
 * unknown makes the profit "not calculated" (null), and every assumption is listed.
 *
 *   sales       = order totals (with shipping and tax), without cancelled and test orders
 *   netRevenue  = sales − refunds and unpaid returns − tax
 *   grossProfit = netRevenue − cost of the products the customers kept
 *   netProfit   = grossProfit − shipping − COD fees − payment fees − other order costs − ads − expenses
 */

export interface SoldLine {
  productId: string | null
  title: string
  quantity: number
  /** Without refunded and removed units; null for orders synced before NEXORA stored it. */
  currentQuantity: number | null
  unitPrice: number
  /** Cost when the order arrived. */
  unitCost: number | null
  /** Cost known today (from the store, or entered by the owner). */
  costToday: number | null
}

export interface SoldOrder {
  id: string
  /** Business day (YYYY-MM-DD). */
  day: string
  total: number
  shipping: number
  tax: number | null
  refunded: number | null
  cod: boolean
  paid: boolean
  cancelled: boolean
  returned: boolean
  confirmed: boolean
  items: SoldLine[]
}

export interface AdFigures {
  spend: number
  value: number
  purchases: number
  clicks: number
}

export interface PeriodInput {
  orders: SoldOrder[]
  costs: CostSettings
  /** not_used: no ad account was ever connected · unavailable: `reason` says why the figure is missing. */
  ads: { state: 'ok'; figures: AdFigures } | { state: 'not_used' } | { state: 'unavailable'; reason: string; figures: AdFigures }
  expenses: number
  /** False: no store was ever connected, so there is nothing to calculate from. */
  hasStore: boolean
  /** Orders in another currency, left out. */
  otherCurrency: number
}

export interface ProductLine {
  productId: string | null
  title: string
  units: number
  sales: number
  cost: number | null
  profit: number | null
  marginPct: number | null
}

export interface Period {
  totals: ProfitTotals
  completeness: ProfitCompleteness
  products: ProductLine[]
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null)

const costOf = (c: OrderCost | null, total: number) => (c ? c.perOrder + (c.percent / 100) * total : 0)
const units = (i: SoldLine) => Math.max(0, i.currentQuantity ?? i.quantity)
const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A cash-on-delivery parcel that came back without being paid: no income, and the goods are back. */
const unpaidReturn = (o: SoldOrder) => o.returned && o.cod && !o.paid

export function calculate(p: PeriodInput): Period {
  const orders = p.orders.filter((o) => !o.cancelled)
  let sales = 0
  let refunds = 0
  let tax = 0
  let productCost = 0
  let shippingCost = 0
  let codFees = 0
  let paymentFees = 0
  let otherCosts = 0
  let unknownCostUnits = 0
  let costFromToday = 0
  let unknownTax = 0
  let unknownRefunds = 0
  let lost = 0
  let codOpen = 0
  const unknownProducts = new Set<string>()
  const products = new Map<string, ProductLine & { unknown: boolean }>()

  for (const o of orders) {
    const back = unpaidReturn(o)
    sales += o.total
    // Nothing was collected for an unpaid return, so nothing of it counts, tax included.
    const refund = back ? o.total : Math.min(o.total, o.refunded ?? 0)
    const taxed = back ? 0 : (o.tax ?? 0)
    refunds += refund
    tax += taxed
    if (o.tax === null) unknownTax++
    if (o.refunded === null) unknownRefunds++
    if (back) lost++
    else if (o.cod && !o.paid) codOpen += o.total - refund

    shippingCost += costOf(p.costs.shipping, o.total)
    otherCosts += costOf(p.costs.other, o.total)
    if (o.cod && !back) codFees += costOf(p.costs.codFee, o.total)
    if (!o.cod) paymentFees += costOf(p.costs.paymentFee, o.total)

    // What the customer paid for goods, shared over the lines by price: discounts, refunds and tax land where they belong.
    const goods = Math.max(0, o.total - refund - taxed - o.shipping)
    const kept = back ? [] : o.items.filter((i) => units(i) > 0)
    const gross = kept.reduce((s, i) => s + i.unitPrice * units(i), 0)
    const count = kept.reduce((s, i) => s + units(i), 0)
    for (const i of kept) {
      const n = units(i)
      const unit = i.unitCost ?? i.costToday
      if (unit === null) {
        unknownCostUnits += n
        unknownProducts.add(i.title)
      } else {
        productCost += unit * n
        if (i.unitCost === null) costFromToday += n
      }
      const key = i.productId ?? `title:${i.title}`
      const line = products.get(key) ?? { productId: i.productId, title: i.title, units: 0, sales: 0, cost: 0, profit: null, marginPct: null, unknown: false }
      line.units += n
      line.sales += goods * (gross > 0 ? (i.unitPrice * n) / gross : n / count)
      if (unit === null) line.unknown = true
      else line.cost = (line.cost ?? 0) + unit * n
      products.set(key, line)
    }
  }

  const missing: MissingInfo[] = []
  const notes: string[] = []
  if (!p.hasStore && !orders.length) missing.push({ key: 'store', text: 'Connect your store so NEXORA can see your orders.', href: '/settings/integrations/' })
  if (unknownCostUnits) {
    const names = [...unknownProducts]
    missing.push({ key: 'product_cost', text: `The cost of ${names.slice(0, 2).map((n) => `“${n}”`).join(' and ')}${names.length > 2 ? ` and ${some(names.length - 2, 'more product')}` : ''} is missing (${some(unknownCostUnits, 'unit')} sold).`, href: '/analytics/?tab=costs' })
  }
  if (orders.length && !p.costs.shipping) missing.push({ key: 'shipping_cost', text: 'You haven’t entered what shipping an order costs you. Enter 0 if it costs nothing.', href: '/analytics/?tab=costs' })
  if (p.ads.state === 'unavailable') missing.push({ key: 'ad_spend', text: p.ads.reason, href: '/settings/integrations/' })

  if (p.ads.state === 'not_used') notes.push('No ad account is connected, so ad costs aren’t included.')
  if (p.otherCurrency) notes.push(`${some(p.otherCurrency, 'order')} in another currency ${p.otherCurrency === 1 ? 'isn’t' : 'aren’t'} included.`)
  if (unknownTax || unknownRefunds) notes.push(`Tax or refunds aren’t known yet for ${some(Math.max(unknownTax, unknownRefunds), 'older order')}; they count as zero until the next full sync.`)
  if (costFromToday) notes.push(`Today’s product cost was used for ${some(costFromToday, 'unit')} sold before the cost was known.`)
  if (orders.some((o) => o.cod && !unpaidReturn(o)) && !p.costs.codFee) notes.push('No cash-on-delivery fee is entered; it counts as zero.')
  if (orders.some((o) => !o.cod) && !p.costs.paymentFee) notes.push('No online payment fee is entered; it counts as zero.')
  if (codOpen > 0) notes.push('Includes cash-on-delivery orders that haven’t been paid yet.')
  if (lost) notes.push(`${some(lost, 'returned cash-on-delivery order')} ${lost === 1 ? 'counts' : 'count'} as no income, with the goods back in stock.`)

  const known = p.hasStore || orders.length > 0
  const netRevenue = sales - refunds - tax
  const gross = known && !unknownCostUnits ? netRevenue - productCost : null
  const spend = p.ads.state === 'ok' ? p.ads.figures.spend : null
  const rest = (p.costs.shipping ? shippingCost : 0) + codFees + paymentFees + otherCosts + (spend ?? 0) + p.expenses
  const complete = gross !== null && (!!p.costs.shipping || !orders.length) && p.ads.state !== 'unavailable'
  const net = complete ? gross - rest : null
  const ad = p.ads.state === 'not_used' ? null : p.ads.figures

  return {
    totals: {
      sales: round2(sales),
      refunds: round2(refunds),
      tax: round2(tax),
      netRevenue: round2(netRevenue),
      orders: orders.length,
      confirmed: orders.filter((o) => o.confirmed).length,
      cancelled: p.orders.length - orders.length,
      returned: orders.filter((o) => o.returned).length,
      productCost: round2(productCost),
      grossProfit: gross === null ? null : round2(gross),
      shippingCost: p.costs.shipping ? round2(shippingCost) : null,
      codFees: round2(codFees),
      paymentFees: round2(paymentFees),
      otherCosts: round2(otherCosts),
      adSpend: spend === null ? null : round2(spend),
      expenses: round2(p.expenses),
      netProfit: net === null ? null : round2(net),
      netProfitAtMost: net === null && known ? round2(netRevenue - productCost - rest) : null,
      grossMarginPct: gross === null ? null : pct(gross, netRevenue),
      netMarginPct: net === null ? null : pct(net, netRevenue),
      averageOrderValue: orders.length ? round2(sales / orders.length) : null,
      roas: ad && ad.spend > 0 ? round2(ad.value / ad.spend) : null
    },
    completeness: { status: missing.length ? 'incomplete' : notes.length ? 'estimated' : 'complete', missing, notes },
    products: [...products.values()]
      .map(({ unknown, ...l }) => {
        const cost = unknown ? null : round2(l.cost ?? 0)
        const profit = cost === null ? null : round2(l.sales - cost)
        return { ...l, sales: round2(l.sales), cost, profit, marginPct: profit === null ? null : pct(profit, l.sales) }
      })
      .sort((a, b) => b.sales - a.sales)
  }
}

/** An owner's expense on each day of a range: one-off on its day, monthly spread over the days of each month. */
export function expenseOn(e: { amount: number; repeats: string; startsOn: string; endsOn: string | null }, day: string): number {
  if (day < e.startsOn || (e.endsOn && day > e.endsOn)) return 0
  if (e.repeats === 'once') return day === e.startsOn ? e.amount : 0
  const [y, m] = day.split('-').map(Number) as [number, number]
  return e.amount / new Date(Date.UTC(y, m, 0)).getUTCDate()
}
