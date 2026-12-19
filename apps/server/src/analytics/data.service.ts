import { Inject, Injectable } from '@nestjs/common'
import type { DateRange } from '@nexora/shared'
import { addDays, localDate, localParts, safeZone, zonedTime } from '../automations/time'
import { PrismaService } from '../core/providers'
import { SettingsService } from '../settings/settings.service'
import { calculate, expenseOn, round2, type AdFigures, type Period, type PeriodInput, type SoldOrder } from './profit'
import { rangeDays } from './range'

export interface AdDay extends AdFigures {
  date: string
  impressions: number
  entityId: string
}

/**
 * Everything needed to calculate any period inside `range`, read once. `orders`, `otherCurrency`
 * and `ads` are in day order, so a period is a slice of them.
 */
export interface Dataset {
  businessId: string
  currency: string
  tz: string
  today: string
  range: DateRange
  orders: SoldOrder[]
  otherCurrency: { day: string }[]
  ads: AdDay[]
  adState: { state: 'ok' | 'not_used' } | { state: 'unavailable'; reason: string }
  /** The first day with ad results; null without an ad account. */
  adsFrom: string | null
  expenses: { label: string; category: string; amount: number; repeats: string; startsOn: string; endsOn: string | null }[]
  costs: PeriodInput['costs']
  sources: { shopify: boolean; meta: boolean }
  hasStore: boolean
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10)
const utc = (d: string) => new Date(`${d}T00:00:00Z`)

/** Rows of `sorted` (in day order) whose day is inside `r`. */
function within<T>(sorted: T[], day: (row: T) => string, r: DateRange): T[] {
  const first = (after: (d: string) => boolean) => {
    let lo = 0
    let hi = sorted.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (after(day(sorted[mid]!))) hi = mid
      else lo = mid + 1
    }
    return lo
  }
  return sorted.slice(first((d) => d >= r.from), first((d) => d > r.to))
}

/** A stable sort by day: rows of the same day keep their order. */
const byDay = <T>(rows: T[], day: (row: T) => string): T[] => rows.sort((a, b) => (day(a) < day(b) ? -1 : day(a) > day(b) ? 1 : 0))

/** Reads a business's own records for analytics. Every query is limited to that business. */
@Injectable()
export class AnalyticsDataService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService
  ) {}

  async zone(businessId: string): Promise<{ tz: string; currency: string; today: string; name: string }> {
    const b = await this.db.business.findUniqueOrThrow({ where: { id: businessId }, select: { timezone: true, currency: true, name: true } })
    const tz = safeZone(b.timezone)
    return { tz, currency: b.currency, today: localParts(tz).date, name: b.name }
  }

  async load(businessId: string, range: DateRange): Promise<Dataset> {
    const { tz, currency, today } = await this.zone(businessId)
    const placed = { businessId, isTest: false, placedAt: { gte: zonedTime(tz, range.from, '00:00'), lt: zonedTime(tz, addDays(range.to, 1), '00:00') } }
    // Orders, their lines and the business's variants as three flat reads at once: for a year of a
    // busy shop this is about twice as fast as one nested read, with the same rows.
    const [orders, lines, variants, integrations, accounts, insights, expenses, costs, stores] = await Promise.all([
      this.db.order.findMany({
        where: placed,
        select: { id: true, placedAt: true, currency: true, total: true, shipping: true, tax: true, refunded: true, paymentMethod: true, financialStatus: true, cancelledAt: true, confirmation: true, fulfillment: true }
      }),
      this.db.orderItem.findMany({
        where: { order: placed },
        select: { orderId: true, variantId: true, title: true, quantity: true, currentQuantity: true, unitPrice: true, unitCost: true },
        orderBy: [{ orderId: 'asc' }, { id: 'asc' }]
      }),
      this.db.variant.findMany({ where: { product: { businessId } }, select: { id: true, productId: true, unitCost: true, ownerCost: true } }),
      this.db.integration.findMany({ where: { businessId, kind: { in: ['shopify', 'meta_ads'] } }, select: { kind: true, status: true, settings: true, meta: true } }),
      this.db.metaAdAccount.findMany({ where: { businessId }, select: { externalId: true, currency: true, campaigns: { select: { externalId: true } } } }),
      this.db.insightDaily.findMany({ where: { businessId, level: 'campaign', date: { gte: utc(range.from), lte: utc(range.to) } }, select: { entityId: true, date: true, spend: true, purchaseValue: true, purchases: true, clicks: true, impressions: true } }),
      this.db.expense.findMany({ where: { businessId, startsOn: { lte: utc(range.to) } } }),
      this.settings.get(businessId, 'analytics.costs'),
      this.db.store.count({ where: { businessId } })
    ])
    const shopify = integrations.find((i) => i.kind === 'shopify')
    const meta = integrations.find((i) => i.kind === 'meta_ads')
    const accountId = (meta?.settings as Record<string, string> | null)?.adAccountId?.replace(/^act_/, '')
    const account = accounts.find((a) => a.externalId === accountId)
    const adsFrom = (meta?.meta as { cursors?: { insightsSince?: string } } | null)?.cursors?.insightsSince ?? null
    // Results of an account in another currency can't be added to this business's money.
    const foreign = new Set(accounts.filter((a) => a.currency !== currency).flatMap((a) => a.campaigns.map((c) => c.externalId)))

    let adState: Dataset['adState']
    if (!accounts.length && !insights.length) adState = { state: meta && meta.status !== 'disconnected' && accountId ? 'ok' : 'not_used' }
    else if (account && account.currency !== currency) adState = { state: 'unavailable', reason: `Your ad account reports in ${account.currency} and your business uses ${currency}, so ad costs can’t be subtracted.` }
    else adState = { state: 'ok' }

    const variantOf = new Map(variants.map((v) => [v.id, v]))
    const itemsOf = new Map<string, (typeof lines)[number][]>()
    for (const l of lines) {
      const list = itemsOf.get(l.orderId)
      if (list) list.push(l)
      else itemsOf.set(l.orderId, [l])
    }
    const mine = orders.filter((o) => o.currency === currency)
    return {
      businessId, currency, tz, today, range,
      orders: byDay(mine.map((o) => ({
        id: o.id,
        day: localDate(tz, o.placedAt),
        total: Number(o.total),
        shipping: Number(o.shipping),
        tax: o.tax === null ? null : Number(o.tax),
        refunded: o.refunded === null ? null : Number(o.refunded),
        cod: o.paymentMethod === 'cod',
        paid: /PAID|REFUNDED/.test(o.financialStatus),
        cancelled: !!o.cancelledAt,
        returned: o.fulfillment === 'returned' || (Number(o.total) > 0 && Number(o.refunded ?? 0) >= Number(o.total)),
        confirmed: o.confirmation === 'confirmed',
        items: (itemsOf.get(o.id) ?? []).map((i) => {
          const variant = i.variantId ? variantOf.get(i.variantId) : undefined
          return {
            productId: variant?.productId ?? null,
            title: i.title,
            quantity: i.quantity,
            currentQuantity: i.currentQuantity,
            unitPrice: Number(i.unitPrice),
            unitCost: i.unitCost === null ? null : Number(i.unitCost),
            costToday: variant?.unitCost != null ? Number(variant.unitCost) : variant?.ownerCost != null ? Number(variant.ownerCost) : null
          }
        })
      })), (o) => o.day),
      otherCurrency: byDay(orders.filter((o) => o.currency !== currency).map((o) => ({ day: localDate(tz, o.placedAt) })), (o) => o.day),
      ads: byDay(insights.filter((i) => !foreign.has(i.entityId)).map((i) => ({ entityId: i.entityId, date: dayOf(i.date), spend: Number(i.spend), value: Number(i.purchaseValue), purchases: i.purchases, clicks: i.clicks, impressions: i.impressions })), (a) => a.date),
      adState,
      adsFrom,
      expenses: expenses.map((e) => ({ label: e.label, category: e.category, amount: Number(e.amount), repeats: e.repeats, startsOn: dayOf(e.startsOn), endsOn: e.endsOn ? dayOf(e.endsOn) : null })),
      costs,
      sources: { shopify: shopify?.status === 'connected', meta: meta?.status === 'connected' },
      hasStore: stores > 0
    }
  }

  /** Any period inside the dataset. */
  period(d: Dataset, r: DateRange): Period {
    const rows = within(d.ads, (a) => a.date, r)
    const sum = (f: (a: AdDay) => number) => rows.reduce((s, a) => s + f(a), 0)
    const figures: AdFigures = { spend: sum((a) => a.spend), value: sum((a) => a.value), purchases: sum((a) => a.purchases), clicks: sum((a) => a.clicks) }
    const until = r.to < d.today ? r.to : d.today
    const early = d.adState.state === 'ok' && d.adsFrom !== null && r.from < d.adsFrom
    return calculate({
      orders: within(d.orders, (o) => o.day, r),
      costs: d.costs,
      ads: d.adState.state === 'not_used' ? { state: 'not_used' } : d.adState.state === 'unavailable' ? { state: 'unavailable', reason: d.adState.reason, figures } : early ? { state: 'unavailable', reason: `NEXORA has ad results from ${d.adsFrom} on. Choose a period after that to see profit.`, figures } : { state: 'ok', figures },
      expenses: this.expenses(d, { from: r.from, to: until }).reduce((s, e) => s + e.amount, 0),
      hasStore: d.hasStore,
      otherCurrency: within(d.otherCurrency, (o) => o.day, r).length
    })
  }

  /** The owner's own expenses in a period, by category; days that haven't come yet don't count. */
  expenses(d: Dataset, r: DateRange): { category: string; amount: number }[] {
    const by = new Map<string, number>()
    const days = r.from <= r.to ? rangeDays(r) : []
    for (const e of d.expenses) {
      const amount = days.reduce((s, day) => s + expenseOn(e, day), 0)
      if (amount) by.set(e.category, (by.get(e.category) ?? 0) + amount)
    }
    return [...by].map(([category, amount]) => ({ category, amount: round2(amount) })).sort((a, b) => b.amount - a.amount)
  }
}
