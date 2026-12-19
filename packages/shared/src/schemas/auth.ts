import { z } from 'zod'
import { Timestamp } from './common'

export const Owner = z.object({ name: z.string(), email: z.string().email() })
export type Owner = z.infer<typeof Owner>

export const AuthStatus = z.object({
  /** True only until the first-run setup has created the owner account. */
  setupRequired: z.boolean(),
  authenticated: z.boolean(),
  owner: Owner.nullable(),
  /** vps: runs day and night on a server · local: on this computer, only while it is on and awake. */
  mode: z.enum(['vps', 'local']).default('vps')
})
export type AuthStatus = z.infer<typeof AuthStatus>

export const Password = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200, 'Use at most 200 characters')

export const SetupInput = z.object({
  businessName: z.string().trim().min(2, 'Enter your business name').max(120),
  ownerName: z.string().trim().min(2, 'Enter your name').max(120),
  email: z.string().trim().email('Enter a valid email address'),
  password: Password,
  currency: z.string().length(3),
  timezone: z.string().min(1),
  country: z.string().length(2)
})
export type SetupInput = z.infer<typeof SetupInput>

export const LoginInput = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password')
})
export type LoginInput = z.infer<typeof LoginInput>

export const ChangePasswordInput = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: Password
})

export const SessionInfo = z.object({
  id: z.string(),
  device: z.string(),
  location: z.string().nullable(),
  lastActiveAt: Timestamp,
  current: z.boolean()
})
export type SessionInfo = z.infer<typeof SessionInfo>

export const Business = z.object({
  name: z.string().trim().min(2, 'Enter your business name').max(120),
  currency: z.string().length(3),
  timezone: z.string().min(1),
  country: z.string().length(2),
  supportEmail: z.string().email('Enter a valid email address').or(z.literal('')),
  supportPhone: z.string().max(40),
  website: z.string().max(200)
})
export type Business = z.infer<typeof Business>

export const ForgotPasswordInput = z.object({ email: z.string().trim().email('Enter a valid email address') })
/**
 * How the reset link reaches the owner. The answer depends only on server configuration, never on
 * whether the email exists, so it can't be used to discover accounts.
 * - email: a link was sent if the address belongs to the owner;
 * - command: no email service is set up; whoever runs the server creates a link with
 *   `npm run cli -- reset-password` (docs/OPERATIONS.md).
 */
export const ForgotPasswordResult = z.object({ ok: z.literal(true), delivery: z.enum(['email', 'command']) })
export const ResetPasswordInput = z.object({ token: z.string().min(20, 'This reset link is incomplete'), newPassword: Password })

/** ok · error · none: not used in this setup (e.g. webhooks in local mode) · unknown: can't be checked from here. */
export const CheckState = z.enum(['ok', 'error', 'none', 'unknown'])
export type CheckState = z.infer<typeof CheckState>

export const SystemStatus = z.object({
  version: z.string(),
  /** vps: runs day and night on a server · local: runs on this computer, only while it is on and awake. */
  mode: z.enum(['vps', 'local']).default('vps'),
  /** When the api process started (uptime). */
  startedAt: z.string().nullable().default(null),
  checkedAt: z.string().nullable().default(null),
  database: z.enum(['ok', 'error']),
  databaseMs: z.number().nullable().default(null),
  worker: z.object({ online: z.boolean(), lastSeenAt: z.string().nullable() }),
  queues: z.array(z.object({ name: z.string(), waiting: z.number().int(), running: z.number().int(), failed: z.number().int(), completed: z.number().int() })),
  /** The web app at the server's public address. */
  web: z.object({ state: CheckState, detail: z.string() }).default({ state: 'unknown', detail: '' }),
  /** Whether Shopify and Meta can reach this server's webhooks. */
  webhooks: z.object({ state: CheckState, address: z.string().nullable(), detail: z.string() }).default({ state: 'unknown', address: null, detail: '' }),
  /** Connections that are switched on, and those with a problem. */
  integrations: z.object({ connected: z.number().int(), problems: z.array(z.object({ kind: z.string(), name: z.string(), error: z.string() })) }).default({ connected: 0, problems: [] }),
  /** The last run of the backup service (infra/docker/backup), or null when none has run here. */
  backup: z.object({ at: z.string(), ok: z.boolean(), detail: z.string(), bytes: z.number() }).nullable().default(null)
})
export type SystemStatus = z.infer<typeof SystemStatus>
