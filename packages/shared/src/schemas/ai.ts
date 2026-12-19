import { z } from 'zod'
import { DateRange, Day, Id, Timestamp } from './common'
import { ConversationMode } from './inbox'
import { AiProvider, IntegrationStatus } from './integrations'

/* -------------------------------------------------------------- knowledge ---- */

export const KnowledgeKind = z.enum(['business', 'product', 'faq', 'shipping', 'policy', 'payment', 'support', 'document'])
export type KnowledgeKind = z.infer<typeof KnowledgeKind>

export const KnowledgeItem = z.object({
  id: Id,
  kind: KnowledgeKind,
  title: z.string(),
  content: z.string(),
  /** document: the text was taken from an uploaded file. */
  source: z.enum(['manual', 'document']).default('manual'),
  fileName: z.string().nullable().default(null),
  /** Off: kept, but the AI doesn't use it. */
  enabled: z.boolean().default(true),
  updatedAt: Timestamp
})
export type KnowledgeItem = z.infer<typeof KnowledgeItem>

/** Longest entry, including text taken from a document (about 60 pages). */
export const KNOWLEDGE_MAX = 200_000

export const KnowledgeInput = z.object({
  kind: KnowledgeKind,
  title: z.string().trim().min(2, 'Add a short title').max(160),
  content: z.string().trim().min(2, 'Add the answer or policy text').max(KNOWLEDGE_MAX, 'This is too long. Split it into smaller entries.'),
  enabled: z.boolean().default(true)
})
export const KnowledgeUpdateInput = KnowledgeInput.extend({ id: Id })

/* ------------------------------------------------------- support behaviour ---- */

/** Each connection can behave differently. default: follow the general setting · off: the AI stays silent there. */
export const ChannelAi = z.object({
  mode: z.enum(['default', 'auto', 'suggest', 'off']),
  /** Extra instructions for this channel only. */
  instructions: z.string().max(1000)
})
export type ChannelAi = z.infer<typeof ChannelAi>

export const MessagingKind = z.enum(['wa_baileys', 'wa_cloud', 'messenger', 'instagram'])
export type MessagingKind = z.infer<typeof MessagingKind>

export const SupportSettings = z.object({
  /** The main switch: off means the AI never drafts or answers a customer anywhere. */
  enabled: z.boolean(),
  tone: z.enum(['friendly', 'professional', 'concise']),
  /** How freely answers are worded. Never affects facts: those always come from your data. */
  creativity: z.enum(['precise', 'balanced', 'creative']),
  replyLength: z.enum(['short', 'medium', 'long']),
  /** ISO 639-1 codes the AI may answer in; the first is the default. */
  languages: z.array(z.string().min(2).max(5)).min(1, 'Choose at least one language'),
  matchCustomerLanguage: z.boolean(),
  instructions: z.string().max(4000),
  /** Say it is an automated assistant in the first reply of a conversation (recommended by Meta, required by law in some places). */
  introduce: z.boolean(),
  /** auto: replies by itself · suggest: drafts wait for your approval · human: stays silent. */
  defaultMode: ConversationMode,
  /** When the AI may answer by itself. At other times it prepares drafts instead. */
  hours: z.enum(['always', 'business_hours', 'outside_business_hours']),
  channels: z.object({ wa_baileys: ChannelAi, wa_cloud: ChannelAi, messenger: ChannelAi, instagram: ChannelAi }),
  escalation: z.object({
    keywords: z.array(z.string().trim().min(1).max(60)).max(50),
    onComplaint: z.boolean(),
    onRefundRequest: z.boolean(),
    whenUnsure: z.boolean(),
    /** Sent to the customer when the AI passes the conversation to you. Empty: nothing is sent. */
    message: z.string().max(500)
  }),
  limits: z.object({
    /** AI replies one customer can get in 24 hours; then the conversation is handed to you. */
    perConversation: z.number().int().min(1).max(200),
    /** AI replies to all customers in 24 hours. */
    perDay: z.number().int().min(1).max(20_000),
    /** AI requests of any kind per day. */
    requestsPerDay: z.number().int().min(1).max(50_000),
    /** Estimated AI cost per calendar month in US dollars; null = no limit. */
    monthlyBudgetUsd: z.number().min(0.1).max(100_000).nullable()
  }),
  provider: z.object({
    primary: AiProvider.nullable(),
    /** Use the other connected providers, in the order they were connected, when the preferred one fails. Only when the owner switches it on. */
    fallback: z.boolean()
  })
})
export type SupportSettings = z.infer<typeof SupportSettings>

export const TestReplyInput = z.object({ message: z.string().trim().min(1, 'Write a test question').max(2000) })
export const TestReply = z.object({
  reply: z.string(),
  sources: z.array(z.string()),
  escalate: z.boolean(),
  /** Why it would be passed to you, when it would. */
  reason: z.string().nullable().default(null),
  provider: z.string(),
  model: z.string()
})
export type TestReply = z.infer<typeof TestReply>

/* ------------------------------------------------------ providers & usage ---- */

export const AiModelInfo = z.object({
  id: z.string(),
  label: z.string(),
  note: z.string(),
  tier: z.enum(['economy', 'balanced', 'strong', 'other']),
  /** US dollars per million tokens; null when NEXORA has no price for the model. */
  inputUsd: z.number().nullable(),
  outputUsd: z.number().nullable()
})
export type AiModelInfo = z.infer<typeof AiModelInfo>

export const AiProviderInfo = z.object({
  kind: AiProvider,
  name: z.string(),
  status: IntegrationStatus,
  enabled: z.boolean(),
  lastError: z.string().nullable(),
  /** Model for customer replies and ad text. */
  model: z.string(),
  /** Model for the business assistant, insights and reports. */
  analysisModel: z.string(),
  models: z.array(AiModelInfo)
})
export type AiProviderInfo = z.infer<typeof AiProviderInfo>

export const AiProviders = z.object({
  providers: z.array(AiProviderInfo),
  /** Day the price list was last checked against the providers' own pages. */
  pricesCheckedOn: Day
})
export type AiProviders = z.infer<typeof AiProviders>

export const ModelId = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,63}$/, 'This isn’t a model name')
export const SetModelInput = z.object({ kind: AiProvider, model: ModelId, analysisModel: ModelId })

export const AiPurpose = z.enum(['support_reply', 'support_test', 'assistant', 'insights', 'report', 'ad_copy', 'address', 'check'])
export type AiPurpose = z.infer<typeof AiPurpose>

export const AiRequestLog = z.object({
  id: Id,
  at: Timestamp,
  provider: AiProvider,
  model: z.string(),
  purpose: AiPurpose,
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costUsd: z.number().nullable(),
  latencyMs: z.number().int(),
  ok: z.boolean(),
  error: z.string().nullable(),
  fallback: z.boolean()
})
export type AiRequestLog = z.infer<typeof AiRequestLog>

const UsageRow = z.object({ key: z.string(), label: z.string(), requests: z.number().int(), tokens: z.number().int(), costUsd: z.number() })
export const AiUsageReport = z.object({
  range: DateRange,
  totals: z.object({
    requests: z.number().int(),
    failed: z.number().int(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    costUsd: z.number(),
    /** Successful requests to a model without a known price: their cost is not in costUsd. */
    unpriced: z.number().int()
  }),
  limits: z.object({
    requestsToday: z.number().int(),
    requestsPerDay: z.number().int(),
    spentThisMonthUsd: z.number(),
    monthlyBudgetUsd: z.number().nullable()
  }),
  series: z.array(z.object({ date: Day, requests: z.number().int(), costUsd: z.number() })),
  byPurpose: z.array(UsageRow),
  byModel: z.array(UsageRow),
  recent: z.array(AiRequestLog)
})
export type AiUsageReport = z.infer<typeof AiUsageReport>

/* -------------------------------------------------------- owner assistant ---- */

export const AssistantThread = z.object({ id: Id, title: z.string(), updatedAt: Timestamp })
export type AssistantThread = z.infer<typeof AssistantThread>

/** A lookup the answer is based on, with the figures exactly as NEXORA read them. */
export const AssistantSource = z.object({
  label: z.string(),
  period: z.string().nullable(),
  facts: z.array(z.object({ label: z.string(), value: z.string() })),
  href: z.string().nullable()
})
export type AssistantSource = z.infer<typeof AssistantSource>

export const AssistantMessage = z.object({
  id: Id,
  role: z.enum(['owner', 'assistant']),
  text: z.string(),
  at: Timestamp,
  sources: z.array(AssistantSource),
  /** Assistant answers only: whether every figure in the text was found in the sources. */
  verified: z.boolean().nullable(),
  /** Figures NEXORA couldn't find in the sources. */
  unverified: z.array(z.string()),
  suggestions: z.array(z.string()),
  model: z.string().nullable()
})
export type AssistantMessage = z.infer<typeof AssistantMessage>

export const AssistantAskInput = z.object({ threadId: Id.nullable(), question: z.string().trim().min(2, 'Ask a question').max(1000) })
export const AssistantAnswer = z.object({ thread: AssistantThread, question: AssistantMessage, answer: AssistantMessage })
export type AssistantAnswer = z.infer<typeof AssistantAnswer>
