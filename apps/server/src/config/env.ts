import { z } from 'zod'

/**
 * All configuration comes from the environment and is validated once at startup: a missing or
 * malformed value stops the process with a clear message instead of failing later.
 * Secrets (database password, master key, SMTP password) never have defaults.
 */
const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true' || v === '1'))

const list = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean) : []))

const mysqlUrl = z.string().regex(/^mysql:\/\/.+\/[A-Za-z0-9_]+(\?.*)?$/, 'Expected mysql://user:password@host:port/database')

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: mysqlUrl,
  /** Sidequest's own database (nexora_jobs). Required by the worker; optional for the api. */
  JOBS_DATABASE_URL: mysqlUrl.optional(),

  /** base64 of 32 random bytes — `npm run cli -- generate-master-key`. */
  NEXORA_MASTER_KEY: z.string().min(40, 'NEXORA_MASTER_KEY must be base64 of 32 random bytes'),
  NEXORA_MASTER_KEY_VERSION: z.coerce.number().int().min(1).max(255).default(1),
  /** "1:base64,2:base64" — older keys, only while values are re-encrypted. */
  NEXORA_PREVIOUS_KEYS: z.string().default(''),

  /** Address owners open NEXORA at, e.g. https://nexora.example.com. Used for links and the origin check. */
  PUBLIC_URL: z.string().url(),
  /**
   * Public https address where Shopify and Meta can reach this server's webhooks, when it differs
   * from PUBLIC_URL (e.g. a Cloudflare Tunnel to a laptop). Without an https address NEXORA can't
   * receive webhooks and checks Shopify for changes every few minutes instead.
   */
  WEBHOOK_BASE_URL: z.string().url().optional(),
  /**
   * vps: runs day and night on a server, reached over https. local: runs on the owner's own
   * computer, only while it is on and awake. Default: local when PUBLIC_URL is this computer's
   * own address (localhost, 127.x, ::1), otherwise vps.
   */
  NEXORA_MODE: z.enum(['vps', 'local']).optional(),
  /**
   * Folder with the built web app (apps/web/out). When set, the api serves it itself, so local mode
   * needs no Caddy. On a VPS, Caddy serves the web app and this stays empty.
   */
  WEB_DIR: z.string().optional(),
  /** Where uploaded ad photos and videos are kept (outside the web root). */
  MEDIA_DIR: z.string().default('data/media'),
  /** Extra browser origins allowed to call the API (desktop app, local development). */
  CORS_ORIGINS: list,
  COOKIE_SECURE: z.enum(['true', 'false', '1', '0']).optional(),
  /** Number of proxy hops to trust for the client IP (1 behind Caddy). */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),

  SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(30).default(7),

  /** Optional e-mail for password-reset links: smtp(s)://user:pass@host:port */
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  /** Shared secret for the worker → api event push on the private network. */
  INTERNAL_TOKEN: z.string().min(24).optional(),
  INTERNAL_API_URL: z.string().url().optional(),

  API_DOCS: bool(false).optional()
})

export type Config = Omit<z.output<typeof Env>, 'COOKIE_SECURE' | 'API_DOCS' | 'NEXORA_MODE'> & {
  mode: 'vps' | 'local'
  cookieSecure: boolean
  apiDocs: boolean
  production: boolean
  allowedOrigins: string[]
  mailEnabled: boolean
  /** https base URL for webhooks, or null when this server can't receive them. */
  webhookBase: string | null
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  // `KEY=` with nothing after it (as in .env.example) means "not set".
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ''))
  const r = Env.safeParse(present)
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  - ${i.path.join('.') || '(env)'}: ${i.message}`)
    throw new Error(`NEXORA configuration is invalid:\n${lines.join('\n')}\nSee apps/server/.env.example.`)
  }
  const e = r.data
  const production = e.NODE_ENV === 'production'
  const loopback = isLoopback(new URL(e.PUBLIC_URL).hostname)
  const mode = e.NEXORA_MODE ?? (loopback ? 'local' : 'vps')
  // Plain http (and so cookies without Secure) only for a server on the owner's own computer, opened
  // at its own address: nothing then crosses a network. Anything reachable from outside needs https.
  // Plain http needs an explicit NEXORA_MODE=local (compose.local.yml sets it) and a loopback address.
  const plainHttpAllowed = e.NEXORA_MODE === 'local' && loopback
  const cookieSecure = e.COOKIE_SECURE === undefined ? production && !(plainHttpAllowed && e.PUBLIC_URL.startsWith('http://')) : e.COOKIE_SECURE === 'true' || e.COOKIE_SECURE === '1'
  if (production && !e.PUBLIC_URL.startsWith('https://') && !plainHttpAllowed) throw new Error('PUBLIC_URL must use https:// in production. Plain http is only allowed with NEXORA_MODE=local at this computer’s own address (http://127.0.0.1:…).')
  if (production && !cookieSecure && !plainHttpAllowed) throw new Error('COOKIE_SECURE cannot be false in production.')
  if (production && !cookieSecure && e.PUBLIC_URL.startsWith('https://')) throw new Error('COOKIE_SECURE cannot be false with an https PUBLIC_URL.')
  const { COOKIE_SECURE: _c, API_DOCS, NEXORA_MODE: _m, ...rest } = e
  return {
    ...rest,
    mode,
    production,
    cookieSecure,
    apiDocs: API_DOCS ?? !production,
    allowedOrigins: [...new Set([new URL(e.PUBLIC_URL).origin, ...e.CORS_ORIGINS])],
    mailEnabled: !!e.SMTP_URL && !!e.MAIL_FROM,
    webhookBase: webhookBase(e.WEBHOOK_BASE_URL ?? e.PUBLIC_URL)
  }
}

/** This computer's own address: localhost, 127.0.0.0/8 or ::1. */
export function isLoopback(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(h) || h === '::1'
}

/** Only a public https address can receive Shopify/Meta webhooks; localhost never can. */
function webhookBase(url: string): string | null {
  const u = new URL(url)
  if (u.protocol !== 'https:' || u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || /^(127\.|10\.|192\.168\.|\[?::1)/.test(u.hostname)) return null
  return u.origin + u.pathname.replace(/\/$/, '')
}
