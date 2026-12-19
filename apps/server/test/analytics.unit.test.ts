import type { CostSettings, Report } from '@nexora/shared'
import { describe, expect, test } from 'vitest'
import { metrics } from '../src/ads/ads.service'
import { buckets } from '../src/analytics/analytics.service'
import { csv, pdf } from '../src/analytics/export'
import { observe, type ObserveInput } from '../src/analytics/observations'
import { calculate, expenseOn, type PeriodInput, type SoldOrder } from '../src/analytics/profit'
import { previousRange, rangeDays } from '../src/analytics/range'
import { scheduledRange } from '../src/analytics/reports.service'

const UNSET: CostSettings = { shipping: null, codFee: null, paymentFee: null, other: null }
const line = (o: Partial<SoldOrder['items'][number]> = {}) => ({ productId: 'p1', title: 'Lamp', quantity: 1, currentQuantity: 1, unitPrice: 100, unitCost: 40, costToday: 40, ...o })
const order = (o: Partial<SoldOrder> = {}): SoldOrder => ({ id: Math.random().toString(), day: '2026-12-01', total: 100, shipping: 0, tax: 0, refunded: 0, cod: false, paid: true, cancelled: false, returned: false, confirmed: false, items: [line()], ...o })
const input = (o: Partial<PeriodInput> = {}): PeriodInput => ({ orders: [order()], costs: { ...UNSET, shipping: { perOrder: 5, percent: 0 } }, ads: { state: 'not_used' }, expenses: 0, hasStore: true, otherCurrency: 0, ...o })

describe('profit calculation', () => {
  test('revenue, gross profit and net profit are three different figures', () => {
    const { totals, completeness } = calculate(
      input({
        orders: [order({ total: 120, tax: 20, items: [line()] }), order({ total: 60, tax: 10, cod: true, paid: true, items: [line({ unitPrice: 50, unitCost: 10 })] })],
        costs: { shipping: { perOrder: 5, percent: 0 }, codFee: { perOrder: 2, percent: 1 }, paymentFee: { perOrder: 0.3, percent: 2 }, other: { perOrder: 1, percent: 0 } },
        ads: { state: 'ok', figures: { spend: 25, value: 100, purchases: 2, clicks: 50 } },
        expenses: 10
      })
    )
    // 180 charged − 30 tax = 150; − 50 goods = 100; − 10 shipping − 2.60 COD − 2.70 card − 2 other − 25 ads − 10 expenses.
    expect(totals).toMatchObject({ sales: 180, tax: 30, netRevenue: 150, productCost: 50, grossProfit: 100, shippingCost: 10, codFees: 2.6, paymentFees: 2.7, otherCosts: 2, adSpend: 25, expenses: 10, netProfit: 47.7, roas: 4, averageOrderValue: 90 })
    expect(totals.grossMarginPct).toBe(66.7)
    expect(totals.netMarginPct).toBe(31.8)
    expect(completeness).toEqual({ status: 'complete', missing: [], notes: [] })
  })

  test('an unknown product cost: no profit is shown, only what is missing and the most it could be', () => {
    const { totals, completeness, products } = calculate(input({ orders: [order(), order({ items: [line({ productId: 'p2', title: 'Vase', unitCost: null, costToday: null })] })] }))
    expect(totals.grossProfit).toBeNull()
    expect(totals.netProfit).toBeNull()
    expect(totals.grossMarginPct).toBeNull()
    expect(totals.netProfitAtMost).toBe(150) // 200 − 40 known cost − 10 shipping
    expect(completeness.status).toBe('incomplete')
    expect(completeness.missing[0]).toMatchObject({ key: 'product_cost', text: expect.stringContaining('Vase') })
    expect(products.find((p) => p.title === 'Vase')).toMatchObject({ cost: null, profit: null })
    expect(products.find((p) => p.title === 'Lamp')).toMatchObject({ cost: 40, profit: 60 })
  })

  test('shipping cost not entered: net profit missing, gross profit known; entering zero is an answer', () => {
    const open = calculate(input({ costs: UNSET }))
    expect(open.totals.grossProfit).toBe(60)
    expect(open.totals.netProfit).toBeNull()
    expect(open.totals.shippingCost).toBeNull()
    expect(open.completeness.missing.map((m) => m.key)).toEqual(['shipping_cost'])
    expect(calculate(input({ costs: { ...UNSET, shipping: { perOrder: 0, percent: 0 } } })).totals.netProfit).toBe(60)
  })

  test('ad costs that can’t be used make net profit unknown instead of too high', () => {
    const r = calculate(input({ ads: { state: 'unavailable', reason: 'Your ad account reports in EUR.', figures: { spend: 50, value: 0, purchases: 0, clicks: 0 } } }))
    expect(r.totals).toMatchObject({ netProfit: null, adSpend: null, grossProfit: 60 })
    expect(r.completeness.missing).toEqual([expect.objectContaining({ key: 'ad_spend' })])
  })

  test('refunds and removed items: money given back and the goods that came back don’t count', () => {
    const r = calculate(input({ orders: [order({ total: 200, refunded: 100, items: [line({ quantity: 2, currentQuantity: 1 })] })], costs: { ...UNSET, shipping: { perOrder: 0, percent: 0 } } }))
    expect(r.totals).toMatchObject({ sales: 200, refunds: 100, netRevenue: 100, productCost: 40, netProfit: 60 })
  })

  test('a returned, never-paid cash-on-delivery order: no income and no product cost, but shipping was paid', () => {
    const r = calculate(input({ orders: [order({ total: 100, tax: 16, cod: true, paid: false, returned: true })], costs: { ...UNSET, shipping: { perOrder: 5, percent: 0 }, codFee: { perOrder: 3, percent: 0 } } }))
    expect(r.totals).toMatchObject({ sales: 100, refunds: 100, tax: 0, netRevenue: 0, productCost: 0, shippingCost: 5, codFees: 0, netProfit: -5, returned: 1 })
  })

  test('cancelled orders are counted but never in sales', () => {
    expect(calculate(input({ orders: [order(), order({ cancelled: true })] })).totals).toMatchObject({ orders: 1, cancelled: 1, sales: 100 })
  })

  test('assumptions are listed: today’s cost, unpaid COD, other currency, missing history', () => {
    const r = calculate(input({ orders: [order({ cod: true, paid: false, tax: null, items: [line({ unitCost: null, costToday: 30 })] })], otherCurrency: 2 }))
    expect(r.totals.productCost).toBe(30)
    expect(r.completeness.status).toBe('estimated')
    expect(r.completeness.notes.join(' ')).toMatch(/Today’s product cost.*|/)
    for (const part of ['another currency', 'Today’s product cost', 'haven’t been paid', 'Tax or refunds aren’t known', 'No cash-on-delivery fee']) expect(r.completeness.notes.join(' ')).toContain(part)
  })

  test('no store: nothing is calculated at all', () => {
    const r = calculate(input({ orders: [], hasStore: false }))
    expect(r.totals).toMatchObject({ grossProfit: null, netProfit: null, netProfitAtMost: null, averageOrderValue: null, roas: null })
    expect(r.completeness.missing[0]!.key).toBe('store')
  })

  test('a discount is shared over the products by price', () => {
    const r = calculate(input({ orders: [order({ total: 135, shipping: 0, items: [line(), line({ productId: 'p2', title: 'Vase', unitPrice: 50, unitCost: 20 })] })] }))
    expect(r.products.map((p) => [p.title, p.sales])).toEqual([['Lamp', 90], ['Vase', 45]])
  })

  test('expenses: once on their day, monthly spread over each month’s days', () => {
    const rent = { amount: 310, repeats: 'monthly', startsOn: '2026-10-15', endsOn: null }
    expect(expenseOn(rent, '2026-10-14')).toBe(0)
    expect(expenseOn(rent, '2026-12-03')).toBe(10)
    expect(rangeDays({ from: '2026-12-01', to: '2026-12-31' }).reduce((s, d) => s + expenseOn(rent, d), 0)).toBeCloseTo(310)
    expect(expenseOn({ amount: 99, repeats: 'once', startsOn: '2026-12-02', endsOn: null }, '2026-12-02')).toBe(99)
    expect(expenseOn({ amount: 99, repeats: 'once', startsOn: '2026-12-02', endsOn: null }, '2026-12-03')).toBe(0)
  })
})

describe('periods', () => {
  test('previous period, weeks and months', () => {
    expect(previousRange({ from: '2026-03-01', to: '2026-03-07' })).toEqual({ from: '2026-02-22', to: '2026-02-28' })
    expect(buckets({ from: '2026-12-03', to: '2026-12-15' }, 'week')).toEqual([{ from: '2026-12-03', to: '2026-12-06' }, { from: '2026-12-07', to: '2026-12-13' }, { from: '2026-12-14', to: '2026-12-15' }])
    expect(buckets({ from: '2026-11-20', to: '2026-12-02' }, 'month').map((b) => b.from)).toEqual(['2026-11-20', '2026-12-01'])
    expect(scheduledRange('monthly', '2027-01-01')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(scheduledRange('weekly', '2026-12-14')).toEqual({ from: '2026-12-07', to: '2026-12-13' })
  })
})

describe('Meta Ads metrics', () => {
  const D = (n: number) => n as never
  test('ratios follow Meta’s definitions and are empty without a base', () => {
    const m = metrics([{ spend: D(30), impressions: 10000, clicks: 200, purchases: 3, purchaseValue: D(150) }, { spend: D(20), impressions: 10000, clicks: 50, purchases: 2, purchaseValue: D(50) }], { reach: 8000, frequency: 2.5 })
    expect(m).toEqual({ spend: 50, impressions: 20000, reach: 8000, frequency: 2.5, clicks: 250, ctr: 1.25, cpc: 0.2, cpm: 2.5, conversions: 5, costPerConversion: 10, conversionValue: 200, roas: 4 })
    expect(metrics([], null)).toMatchObject({ spend: 0, ctr: null, cpc: null, cpm: null, costPerConversion: null, roas: null, reach: null })
    // Purchases without a value: the return is unknown, not zero.
    expect(metrics([{ spend: D(30), impressions: 100, clicks: 2, purchases: 3, purchaseValue: D(0) }], null).roas).toBeNull()
  })
})

describe('observations', () => {
  const totals = (o: PeriodInput) => calculate(o).totals
  const report = (o: PeriodInput, extra = {}) => ({ range: { from: '2026-12-01', to: '2026-12-07' }, granularity: 'day' as const, sources: { shopify: true, meta: true }, totals: totals(o), previous: totals(o), completeness: calculate(o).completeness, conversion: [], series: [], products: [], expenses: [], campaigns: [], ...extra })
  const support = { conversations: 0, incoming: 0, aiReplies: 0, ownerReplies: 0, automatic: 0, medianReplyMinutes: null, handovers: 0, reasons: [], waiting: 0, aiResolvedPct: null, byChannel: { wa_baileys: 0, wa_cloud: 0, messenger: 0, instagram: 0 } }
  const base = (o: Partial<ObserveInput>): ObserveInput => ({ now: report(input()), before: report(input()), currency: 'USD', today: '2026-12-10', days: 7, lowStock: [], support, ...o }) as ObserveInput

  test('a change in sales names its size and its main reason', () => {
    const o = observe(base({ now: report(input({ orders: [order(), order(), order()] })) }))
    expect(o[0]).toMatchObject({ kind: 'sales', tone: 'success', title: 'Sales rose 200% to $300.00' })
    expect(o[0]!.detail).toContain('more orders')
    expect(o.find((x) => x.kind === 'profit')).toMatchObject({ title: 'Net profit was $165.00' })
    expect(o.map((x) => x.id)).toEqual(o.map((_, i) => `o${i + 1}`))
  })

  test('campaigns are judged against the margin, spend spikes against a usual day', () => {
    const campaigns = [{ id: 'a', name: 'Weak', spend: 100, revenue: 120, roas: 1.2, purchases: 2 }, { id: 'b', name: 'Strong', spend: 100, revenue: 500, roas: 5, purchases: 9 }, { id: 'c', name: 'Silent', spend: 50, revenue: 0, roas: 0, purchases: 0 }]
    const series = [10, 12, 11, 60, 10, 12].map((adSpend, i) => ({ period: `2026-12-0${i + 1}`, orders: 1, sales: 1, netRevenue: 1, adSpend, netProfit: 1 }))
    const titles = observe(base({ now: report(input(), { campaigns, series }) })).map((x) => x.title)
    expect(titles).toEqual(expect.arrayContaining(['“Strong” brings the best return', '“Silent” spent $50.00 without a sale', '“Weak” isn’t paying for itself', 'Unusually high ad spend on 2026-12-04']))
  })

  test('missing costs and low stock are reported; nothing is made up for an empty shop', () => {
    const o = observe(base({ now: report(input({ costs: UNSET })), lowStock: [{ productId: 'p1', title: 'Lamp', available: 2, threshold: 5 }] }))
    expect(o.some((x) => x.kind === 'profit')).toBe(false)
    expect(o.find((x) => x.kind === 'missing')!.detail).toContain('shipping')
    expect(o.find((x) => x.kind === 'inventory')!.title).toBe('Only 2 left of Lamp')
    const empty = report(input({ orders: [] }))
    expect(observe(base({ now: empty, before: empty })).map((x) => x.title)).toEqual(['No orders in this period'])
  })
})

describe('report files', () => {
  const report: Report = {
    id: 'r1', kind: 'sales', title: 'Sales report, 1 Dec 2026 – 7 Dec 2026', range: { from: '2026-12-01', to: '2026-12-07' }, createdAt: '2026-12-08T08:00:00.000Z', createdBy: 'owner', currency: 'EUR',
    sections: [{ title: 'Sales', figures: [{ label: 'Sales', type: 'money', value: 1234.5, previous: null, note: null }], table: { columns: [{ label: 'Product', type: 'text' }, { label: 'Sales', type: 'money' }], rows: [['=HYPERLINK("http://evil")', 10], ['Vase, "blue"', -3], ['Żółta lampa Ψ Ж', 5]] }, note: null }],
    observations: [{ id: 'o1', kind: 'sales', tone: 'info', title: 'Sales were €1,234.50', detail: 'Fine.', href: null }], missing: [], ai: { summary: null, suggestions: [], model: null, unavailable: 'No AI.' }
  }
  test('CSV: plain numbers, quoted text, and no text a spreadsheet would run as a formula', () => {
    const out = csv(report, 'Lumen Home')
    expect(out.startsWith('﻿')).toBe(true)
    expect(out).toContain('Sales (EUR),1234.5,,')
    expect(out).toContain(`"'=HYPERLINK(""http://evil"")",10`)
    expect(out).toContain('"Vase, ""blue""",-3')
  })
  test('PDF: a real file, with as many pages as it needs', async () => {
    const small = await pdf(report, 'Lumen Home')
    expect(small.subarray(0, 5).toString()).toBe('%PDF-')
    const rows = Array.from({ length: 200 }, (_, i) => [`Product ${i}`, i])
    const long = await pdf({ ...report, sections: [{ ...report.sections[0]!, table: { ...report.sections[0]!.table!, rows } }] }, 'Lumen Home')
    const pages = (b: Buffer) => b.toString('latin1').match(/\/Type \/Page\b/g)!.length
    expect(pages(small)).toBe(1)
    expect(pages(long)).toBeGreaterThan(3)
    expect(pages(long)).toBeLessThan(9)
  })
})
