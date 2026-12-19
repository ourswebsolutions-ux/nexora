import { z } from 'zod'
import { Timestamp } from './common'

export const IntegrationKind = z.enum([
  'shopify',
  'meta_ads',
  'meta_conversions',
  'wa_baileys',
  'wa_cloud',
  'messenger',
  'instagram',
  'openai',
  'gemini',
  'claude'
])
export type IntegrationKind = z.infer<typeof IntegrationKind>

export const WhatsAppProvider = z.enum(['wa_baileys', 'wa_cloud'])
export type WhatsAppProvider = z.infer<typeof WhatsAppProvider>

export const AiProvider = z.enum(['openai', 'gemini', 'claude'])
export type AiProvider = z.infer<typeof AiProvider>

/**
 * unverified: keys are saved (encrypted) but NEXORA has not checked them with the provider yet.
 * It does not count as connected: automations, AI replies and WhatsApp sending stay off until the
 * connection is checked.
 */
export const IntegrationStatus = z.enum(['connected', 'disconnected', 'error', 'connecting', 'unverified'])
export type IntegrationStatus = z.infer<typeof IntegrationStatus>

/** Secrets are never returned: only whether they are set and a short hint (last 4 characters). */
export const CredentialState = z.object({
  configured: z.boolean(),
  hint: z.string().nullable(),
  updatedAt: Timestamp.nullable()
})
export type CredentialState = z.infer<typeof CredentialState>

export const Integration = z.object({
  kind: IntegrationKind,
  status: IntegrationStatus,
  enabled: z.boolean(),
  /** Human-readable account, e.g. "lumen-home.myshopify.com" or "+44 7700 900123". */
  account: z.string().nullable(),
  lastSyncAt: Timestamp.nullable(),
  /** Plain-language error for the owner; technical detail stays in server logs. */
  lastError: z.string().nullable(),
  credentials: z.record(z.string(), CredentialState),
  /** Non-secret values (IDs, selected model, store domain). */
  settings: z.record(z.string(), z.string()),
  /** Address Shopify/Meta must send events to, when the integration uses webhooks. */
  webhookUrl: z.string().nullable(),
  /** Meta asks for this "verify token" together with the address above. Only proves the address is yours. */
  webhookVerifyToken: z.string().nullable().default(null),
  /** When NEXORA last checked the connection with the provider. */
  checkedAt: Timestamp.nullable().default(null),
  /** Permissions the integration needs, and whether the provider granted them (known after a check). */
  permissions: z.array(z.object({ label: z.string(), granted: z.boolean().nullable() })).default([]),
  /** Plain-language facts about the connection, e.g. "Live updates are off — checking every 5 minutes". */
  notes: z.array(z.object({ tone: z.enum(['info', 'warning']), text: z.string() })).default([])
})
export type Integration = z.infer<typeof Integration>

/** One line of an integration's recent history, in plain language (no payloads, no secrets). */
export const IntegrationActivity = z.object({
  at: Timestamp,
  ok: z.boolean(),
  text: z.string()
})
export type IntegrationActivity = z.infer<typeof IntegrationActivity>

/** A setting the owner picks from what the provider reports (e.g. which Meta ad account to use). */
export const IntegrationChoice = z.object({
  key: z.string(),
  label: z.string(),
  value: z.string().nullable(),
  options: z.array(z.object({ value: z.string(), label: z.string(), detail: z.string().nullable() }))
})
export type IntegrationChoice = z.infer<typeof IntegrationChoice>

export const ConnectInput = z.object({
  kind: IntegrationKind,
  credentials: z.record(z.string(), z.string()),
  settings: z.record(z.string(), z.string()).default({})
})
export type ConnectInput = z.infer<typeof ConnectInput>

export const KindInput = z.object({ kind: IntegrationKind })
export const SetEnabledInput = z.object({ kind: IntegrationKind, enabled: z.boolean() })

export const TestResult = z.object({ ok: z.boolean(), message: z.string() })
export type TestResult = z.infer<typeof TestResult>

/* ------------------------------------------------------------- WhatsApp ---- */

export const BaileysAccountStatus = z.enum(['connected', 'pairing', 'disconnected', 'logged_out', 'error'])
export const BaileysAccount = z.object({
  id: z.string(),
  label: z.string(),
  phone: z.string().nullable(),
  status: BaileysAccountStatus,
  lastActivityAt: Timestamp.nullable(),
  sentToday: z.number().int(),
  dailyLimit: z.number().int()
})
export type BaileysAccount = z.infer<typeof BaileysAccount>

export const PairingState = z.object({
  accountId: z.string(),
  status: z.enum(['waiting', 'qr', 'connected', 'expired', 'error']),
  /** data: URL of the QR image; rendered by the server so session material never reaches the browser. */
  qr: z.string().nullable(),
  message: z.string().nullable()
})
export type PairingState = z.infer<typeof PairingState>

/**
 * Which WhatsApp connection sends by default. A single automation can override it with its own
 * "Send with" setting (AutomationState.config.provider) — that is the only per-automation choice,
 * so there is one source of truth.
 */
export const WhatsAppRouting = z.object({
  defaultProvider: WhatsAppProvider.nullable(),
  /** Only honoured when both providers are connected with different numbers. */
  fallbackEnabled: z.boolean()
})
export type WhatsAppRouting = z.infer<typeof WhatsAppRouting>
