import { z } from 'zod'
import { DateRange, Day, Granularity, Id, Timestamp, Tone, Trend } from './common'

/** Something NEXORA needs before a figure can be calculated. */
export const MissingInfo = z.object({
  key: z.enum(['product_cost', 'shipping_cost', 'ad_spend', 'refunds', 'currency', 'store']),
  text: z.string(),
  /** Where the owner can add it. */
  href: z.string().nullable()
})
export type MissingInfo = z.infer<typeof MissingInfo>

export const ProfitCompleteness = z.object({
  /** incomplete: a required cost is missing, so profit isn't calculated · estimated: calculated, with the assumptions in notes. */
  status: z.enum(['complete', 'estimated', 'incomplete']),
  missing: z.array(MissingInfo),
  /** Plain assumptions, e.g. "Today's cost was used for 3 older orders". */
  notes: z.array(z.string())
})
export type ProfitCompleteness = z.infer<typeof ProfitCompleteness>

export const InventoryAlert = z.object({
  productId: z.string(),
  title: z.string(),
  available: z.number().int(),
  threshold: z.number().int()
})

/** Like Trend, for figures that can't always be calculated. */
export const MaybeTrend = z.object({ value: z.number().nullable(), previous: z.number().nullable() })

export const DashboardSummary = z.object({
  range: DateRange,
  /** Which data sources are connected; drives empty states instead of zeros. */
  sources: z.object({ shopify: z.boolean(), meta: z.boolean(), messaging: z.boolean() }),
  orders: z.object({ total: Trend, confirmed: z.number().int(), pending: z.number().int(), cancelled: z.number().int() }),
  revenue: Trend,
  /** Net profit; null when a required cost is missing (see completeness). */
  profit: MaybeTrend.extend({ completeness: ProfitCompleteness }),
  /** null: no ad account, or its figures can't be used (see profit.completeness). */
  adSpend: MaybeTrend,
  roas: z.object({ value: z.number().nullable(), previous: z.number().nullable() }),
  activeCampaigns: z.number().int(),
  messages: z.object({ whatsapp: z.number().int(), messenger: z.number().int(), instagram: z.number().int() }),
  support: z.object({ open: z.number().int(), needsHuman: z.number().int(), aiResolvedPct: z.number().nullable() }),
  inventoryAlerts: z.array(InventoryAlert),
  automations: z.object({ enabled: z.number().int(), total: z.number().int(), failedToday: z.number().int() }),
  series: z.array(z.object({ date: Day, revenue: z.number(), orders: z.number().int(), adSpend: z.number().nullable() }))
})
export type DashboardSummary = z.infer<typeof DashboardSummary>

export const ActivityItem = z.object({
  id: z.string(),
  at: Timestamp,
  kind: z.enum(['order', 'message', 'ad', 'automation', 'system']),
  title: z.string(),
  detail: z.string().nullable(),
  /** Money stays a number so the app formats it in the business currency. */
  amount: z.number().nullable(),
  tone: Tone,
  href: z.string().nullable()
})
export type ActivityItem = z.infer<typeof ActivityItem>

/* --------------------------------------------------------------- analytics ---- */

export const AnalyticsQuery = z.object({ range: DateRange, granularity: Granularity })
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>

/**
 * How the figures relate (docs/ARCHITECTURE.md, "Profit"):
 *   sales        what customers were charged (including shipping and tax), without cancelled and test orders
 *   netRevenue   = sales − refunds and unpaid returns − tax
 *   grossProfit  = netRevenue − productCost
 *   netProfit    = grossProfit − shipping − COD fees − payment fees − other order costs − adSpend − expenses
 * grossProfit and netProfit are null when a cost they need is missing.
 */
export const ProfitTotals = z.object({
  sales: z.number(),
  refunds: z.number(),
  tax: z.number(),
  netRevenue: z.number(),
  orders: z.number().int(),
  confirmed: z.number().int(),
  cancelled: z.number().int(),
  returned: z.number().int(),
  /** Known product costs only (see completeness when some are missing). */
  productCost: z.number(),
  grossProfit: z.number().nullable(),
  shippingCost: z.number().nullable(),
  codFees: z.number(),
  paymentFees: z.number(),
  otherCosts: z.number(),
  adSpend: z.number().nullable(),
  expenses: z.number(),
  netProfit: z.number().nullable(),
  /** When netProfit is null: net revenue minus every cost that is known. The real profit is this or less. */
  netProfitAtMost: z.number().nullable(),
  grossMarginPct: z.number().nullable(),
  netMarginPct: z.number().nullable(),
  averageOrderValue: z.number().nullable(),
  roas: z.number().nullable()
})
export type ProfitTotals = z.infer<typeof ProfitTotals>

export const ConversionMetric = z.object({
  key: z.string(),
  label: z.string(),
  value: z.number().nullable(),
  /** Why there is no value. */
  reason: z.string().nullable()
})

export const AnalyticsReport = z.object({
  range: DateRange,
  granularity: Granularity,
  sources: z.object({ shopify: z.boolean(), meta: z.boolean() }),
  totals: ProfitTotals,
  /** The same-length period before. */
  previous: ProfitTotals,
  completeness: ProfitCompleteness,
  conversion: z.array(ConversionMetric),
  series: z.array(
    z.object({ period: Day, orders: z.number().int(), sales: z.number(), netRevenue: z.number(), adSpend: z.number().nullable(), netProfit: z.number().nullable() })
  ),
  products: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      units: z.number().int(),
      sales: z.number(),
      cost: z.number().nullable(),
      profit: z.number().nullable(),
      marginPct: z.number().nullable(),
      available: z.number().int().nullable()
    })
  ),
  expenses: z.array(z.object({ category: z.string(), amount: z.number() })),
  campaigns: z.array(
    z.object({ id: z.string(), name: z.string(), spend: z.number(), revenue: z.number(), roas: z.number().nullable(), purchases: z.number().int() })
  )
})
export type AnalyticsReport = z.infer<typeof AnalyticsReport>

export const ExportInput = z.object({ range: DateRange, format: z.enum(['csv', 'pdf']) })
export type ExportInput = z.infer<typeof ExportInput>

/* ------------------------------------------------------------------- costs ---- */

/** A cost per order: a fixed amount, a share of the order total, or both. Zero is a valid answer. */
export const OrderCost = z.object({ perOrder: z.number().min(0).max(1_000_000), percent: z.number().min(0).max(100) })
export type OrderCost = z.infer<typeof OrderCost>

/** null: the owner hasn't said yet. */
export const CostSettings = z.object({
  shipping: OrderCost.nullable(),
  /** Cash-on-delivery orders only. */
  codFee: OrderCost.nullable(),
  /** Orders paid online only. */
  paymentFee: OrderCost.nullable(),
  other: OrderCost.nullable()
})
export type CostSettings = z.infer<typeof CostSettings>

export const EXPENSE_CATEGORIES = ['rent', 'salaries', 'packaging', 'software', 'marketing', 'taxes', 'other'] as const
export const ExpenseInput = z
  .object({
    label: z.string().trim().min(2, 'Name this expense').max(120),
    category: z.enum(EXPENSE_CATEGORIES),
    amount: z.number().positive('Enter an amount').max(100_000_000),
    repeats: z.enum(['once', 'monthly']),
    startsOn: Day,
    endsOn: Day.nullable()
  })
  .refine((e) => !e.endsOn || e.endsOn >= e.startsOn, { message: 'The end must be after the start', path: ['endsOn'] })
export const Expense = z.object({
  id: Id,
  label: z.string(),
  category: z.enum(EXPENSE_CATEGORIES),
  amount: z.number(),
  repeats: z.enum(['once', 'monthly']),
  startsOn: Day,
  endsOn: Day.nullable()
})
export type Expense = z.infer<typeof Expense>

/** A product option and what it costs the business. */
export const ProductCost = z.object({
  variantId: Id,
  title: z.string(),
  price: z.number(),
  /** "Cost per item" from the store; when it has one, it is used. */
  storeCost: z.number().nullable(),
  ownerCost: z.number().nullable(),
  /** Units sold in the last 90 days. */
  sold: z.number().int()
})
export type ProductCost = z.infer<typeof ProductCost>
export const SetProductCostInput = z.object({ variantId: Id, cost: z.number().min(0).max(100_000_000).nullable() })

/* ---------------------------------------------------------------- insights ---- */

/** A fact NEXORA calculated from the business's own records. Never written by AI. */
export const Observation = z.object({
  id: z.string(),
  kind: z.enum(['sales', 'profit', 'product', 'campaign', 'spend', 'inventory', 'support', 'missing']),
  tone: Tone,
  title: z.string(),
  detail: z.string(),
  href: z.string().nullable()
})
export type Observation = z.infer<typeof Observation>

/** Advice written by AI from the observations. NEXORA never carries it out by itself. */
export const AiSuggestion = z.object({
  title: z.string(),
  detail: z.string(),
  /** Ids of the observations it is based on. */
  basedOn: z.array(z.string()),
  href: z.string().nullable()
})
export type AiSuggestion = z.infer<typeof AiSuggestion>

export const AiWriting = z.object({
  summary: z.string().nullable(),
  suggestions: z.array(AiSuggestion),
  model: z.string().nullable(),
  /** Why there is no AI text, when there isn't. */
  unavailable: z.string().nullable()
})
export type AiWriting = z.infer<typeof AiWriting>

export const Insights = z.object({
  id: Id,
  range: DateRange,
  createdAt: Timestamp,
  observations: z.array(Observation),
  ai: AiWriting
})
export type Insights = z.infer<typeof Insights>

/* ----------------------------------------------------------------- reports ---- */

export const ReportKind = z.enum(['daily', 'weekly', 'monthly', 'sales', 'advertising', 'profit', 'support'])
export type ReportKind = z.infer<typeof ReportKind>

const CellType = z.enum(['text', 'money', 'usd', 'number', 'percent', 'ratio'])
export type CellType = z.infer<typeof CellType>
const Cell = z.union([z.string(), z.number()]).nullable()

export const ReportSection = z.object({
  title: z.string(),
  /** Headline figures. previous: the same-length period before, when it can be compared. */
  figures: z.array(z.object({ label: z.string(), type: CellType, value: Cell, previous: Cell, note: z.string().nullable() })),
  table: z.object({ columns: z.array(z.object({ label: z.string(), type: CellType })), rows: z.array(z.array(Cell)) }).nullable(),
  note: z.string().nullable()
})
export type ReportSection = z.infer<typeof ReportSection>

export const ReportListItem = z.object({ id: Id, kind: ReportKind, title: z.string(), range: DateRange, createdAt: Timestamp, createdBy: z.enum(['owner', 'schedule']) })
export type ReportListItem = z.infer<typeof ReportListItem>

export const Report = ReportListItem.extend({
  currency: z.string(),
  sections: z.array(ReportSection),
  observations: z.array(Observation),
  missing: z.array(MissingInfo),
  ai: AiWriting
})
export type Report = z.infer<typeof Report>

export const GenerateReportInput = z.object({ kind: ReportKind, range: DateRange })
export const ExportReportInput = z.object({ id: Id, format: z.enum(['csv', 'pdf']) })
