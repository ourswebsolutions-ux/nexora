import { z } from 'zod'
import { DateRange, Day, Id, Timestamp } from './common'

export const CampaignObjective = z.enum(['sales', 'traffic', 'engagement', 'leads', 'awareness'])
export type CampaignObjective = z.infer<typeof CampaignObjective>

export const CampaignStatus = z.enum(['active', 'paused', 'in_review', 'draft', 'ended', 'error'])
export type CampaignStatus = z.infer<typeof CampaignStatus>

export const Campaign = z.object({
  id: Id,
  name: z.string(),
  objective: CampaignObjective,
  status: CampaignStatus,
  dailyBudget: z.number(),
  spend: z.number(),
  impressions: z.number().int(),
  clicks: z.number().int(),
  ctr: z.number().nullable(),
  cpc: z.number().nullable(),
  purchases: z.number().int(),
  revenue: z.number(),
  roas: z.number().nullable(),
  startedAt: Timestamp.nullable(),
  endsAt: Timestamp.nullable(),
  /** campaign: one daily budget for the whole campaign (can be changed here) · adset: set per ad set in Meta. */
  budgetLevel: z.enum(['campaign', 'adset']).default('campaign'),
  /** Meta's own reason when the campaign can't run (e.g. "Disapproved"). */
  statusDetail: z.string().nullable().default(null)
})
export type Campaign = z.infer<typeof Campaign>

export const SpendGuard = z.object({
  /** approval: every change waits for the owner · automatic: changes inside the limits run on their own. */
  mode: z.enum(['approval', 'automatic']),
  dailyCap: z.number().min(0),
  monthlyCap: z.number().min(0),
  maxBudgetIncreasePct: z.number().min(0).max(100)
})
export type SpendGuard = z.infer<typeof SpendGuard>

export const AdsOverview = z.object({
  spend: z.number(),
  revenue: z.number(),
  roas: z.number().nullable(),
  purchases: z.number().int(),
  impressions: z.number().int(),
  clicks: z.number().int(),
  ctr: z.number().nullable(),
  cpc: z.number().nullable(),
  spendToday: z.number(),
  spendThisMonth: z.number(),
  series: z.array(z.object({ date: Day, spend: z.number(), revenue: z.number() })),
  guard: SpendGuard
})
export type AdsOverview = z.infer<typeof AdsOverview>

export const RecommendationKind = z.enum(['pause', 'increase_budget', 'decrease_budget', 'new_creative', 'audience'])
export const Recommendation = z.object({
  id: Id,
  kind: RecommendationKind,
  campaignId: z.string(),
  campaignName: z.string(),
  title: z.string(),
  reason: z.string(),
  change: z.object({ from: z.number().nullable(), to: z.number().nullable() }).nullable(),
  status: z.enum(['pending', 'approved', 'rejected', 'executed', 'blocked']),
  /** Why the spending limits stopped it, when status is "blocked". */
  blockedReason: z.string().nullable(),
  createdAt: Timestamp
})
export type Recommendation = z.infer<typeof Recommendation>

export const DecideInput = z.object({ id: Id, decision: z.enum(['approve', 'reject']) })
export const SetCampaignStatusInput = z.object({ id: Id, status: z.enum(['active', 'paused']) })
/** Change a campaign's name or daily budget. Budget increases are limited by the spending limits. */
export const UpdateCampaignInput = z
  .object({
    id: Id,
    name: z.string().trim().min(2, 'Name the campaign').max(120).optional(),
    dailyBudget: z.number().positive('Enter a daily budget').optional()
  })
  .refine((v) => v.name !== undefined || v.dailyBudget !== undefined, { message: 'Nothing to change' })
export type UpdateCampaignInput = z.infer<typeof UpdateCampaignInput>
export const CampaignsQuery = z.object({ range: DateRange })

export const Product = z.object({
  id: Id,
  title: z.string(),
  price: z.number(),
  available: z.number().int().nullable(),
  imageColor: z.string().nullable(),
  /** Product photo from the store, when it has one. */
  imageUrl: z.string().nullable().default(null)
})
export type Product = z.infer<typeof Product>

export const MediaAsset = z.object({
  id: Id,
  kind: z.enum(['image', 'video']),
  name: z.string(),
  url: z.string(),
  size: z.number().int()
})
export type MediaAsset = z.infer<typeof MediaAsset>

export const AdBrief = z.object({
  productId: Id,
  mediaId: Id,
  price: z.number().positive('Enter the price'),
  dailyBudget: z.number().positive('Enter a daily budget'),
  durationDays: z.number().int().min(1).max(90),
  countries: z.array(z.string().length(2)).min(1, 'Choose at least one country'),
  objective: CampaignObjective
})
export type AdBrief = z.infer<typeof AdBrief>

export const AdCopy = z.object({
  primaryTexts: z.array(z.string()),
  headlines: z.array(z.string()),
  descriptions: z.array(z.string()),
  /** null when audience suggestions are switched off in Automations. */
  audience: z
    .object({
      summary: z.string(),
      ageMin: z.number().int(),
      ageMax: z.number().int(),
      interests: z.array(z.string())
    })
    .nullable(),
  tips: z.array(z.string())
})
export type AdCopy = z.infer<typeof AdCopy>

export const CreateCampaignInput = AdBrief.extend({
  name: z.string().trim().min(2, 'Name the campaign').max(120),
  primaryText: z.string().trim().min(1, 'Choose the ad text'),
  headline: z.string().trim().min(1, 'Choose a headline').max(60),
  description: z.string().trim().max(60),
  /** draft: saved for review · publish: sent to Meta (paused, then activated if limits allow). */
  action: z.enum(['draft', 'publish'])
})
export type CreateCampaignInput = z.infer<typeof CreateCampaignInput>

export const CreateCampaignResult = z.object({
  campaign: Campaign,
  /** Plain explanation of what happened, e.g. "Waiting for your approval". */
  message: z.string()
})

/* --------------------------------------------------------------- analytics ---- */

/** Ratios are null when they can't be calculated (no clicks, no sales…), never zero. */
export const AdMetrics = z.object({
  spend: z.number(),
  impressions: z.number().int(),
  /** People reached. Meta counts each person once per period, so it can't be added up from days. */
  reach: z.number().int().nullable(),
  frequency: z.number().nullable(),
  clicks: z.number().int(),
  ctr: z.number().nullable(),
  cpc: z.number().nullable(),
  cpm: z.number().nullable(),
  conversions: z.number().int(),
  costPerConversion: z.number().nullable(),
  conversionValue: z.number(),
  roas: z.number().nullable()
})
export type AdMetrics = z.infer<typeof AdMetrics>

export const AdsInsights = z.object({
  range: DateRange,
  currency: z.string(),
  lastSyncAt: Timestamp.nullable(),
  totals: AdMetrics,
  previous: AdMetrics,
  series: z.array(z.object({ date: Day, spend: z.number(), impressions: z.number().int(), clicks: z.number().int(), conversions: z.number().int(), conversionValue: z.number() })),
  campaigns: z.array(AdMetrics.extend({ id: Id, name: z.string(), status: CampaignStatus, previousSpend: z.number(), previousRoas: z.number().nullable() })),
  /** Metrics Meta didn't report for this period, and why. */
  unavailable: z.array(z.object({ metric: z.string(), reason: z.string() }))
})
export type AdsInsights = z.infer<typeof AdsInsights>
