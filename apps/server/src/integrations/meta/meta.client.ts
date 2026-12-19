import { createHmac } from 'node:crypto'
import type { LogEntry } from '../integration-log.service'
import { ProviderError, errorBody, providerRequest, type FetchLike } from '../provider-http'

/** Graph / Marketing API version NEXORA is written against (current as of December 2026). */
export const META_API_VERSION = 'v27.0'
export const META_GRAPH = `https://graph.facebook.com/${META_API_VERSION}`

export interface MetaErrorBody {
  error?: {
    message?: string
    type?: string
    code?: number
    error_subcode?: number
    error_user_title?: string
    error_user_msg?: string
    is_transient?: boolean
    fbtrace_id?: string
  }
}

/** A Meta API error with Meta's own codes kept, for callers that need them. */
export class MetaError extends ProviderError {
  constructor(
    kind: ProviderError['kind'],
    userMessage: string,
    httpStatus: number | null,
    detail: string,
    readonly code: number | null,
    readonly subcode: number | null
  ) {
    super(kind, userMessage, httpStatus, detail)
    this.name = 'MetaError'
  }
}

const RATE_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80003, 80004, 80005, 80006, 80008, 80009, 80014])

/** Meta's error JSON → a plain-language error. Prefers Meta's own user-facing text when it gives one. */
export function metaError(e: ProviderError): ProviderError {
  const body = errorBody(e) as MetaErrorBody | undefined
  const err = body?.error
  if (!err) return e
  const code = err.code ?? null
  const sub = err.error_subcode ?? null
  const detail = `${e.detail} · code ${code}${sub ? `/${sub}` : ''}: ${err.message ?? ''} (trace ${err.fbtrace_id ?? '-'})`.slice(0, 500)
  const metaSays = err.error_user_msg ? ` Meta says: “${err.error_user_msg}”` : ''
  const make = (kind: ProviderError['kind'], msg: string) => new MetaError(kind, msg, e.httpStatus, detail, code, sub)
  if (code === 190) {
    if (sub === 463) return make('auth', 'Your Meta access token has expired. Create a system user token that never expires and paste it here.')
    if (sub === 460) return make('auth', 'Your Meta access token stopped working because a password changed. Create a new token.')
    return make('auth', 'Meta didn’t accept the access token. Check it, or create a new system user token.')
  }
  if (code !== null && RATE_CODES.has(code)) return make('rate_limited', 'Meta is limiting requests for this ad account right now. NEXORA will try again shortly.')
  if (code === 270) return make('permission', 'Meta limits this app to development access: the token’s user must be an admin of both the app and the ad account.')
  if (code === 10 || (code !== null && code >= 200 && code <= 299) || code === 3)
    return make('permission', `Meta refused this: the token is missing a permission or access to this asset.${metaSays}`)
  if (code === 368) return make('permission', `Meta blocked this action.${metaSays}`)
  if (code === 2635) return make('invalid', 'Meta no longer supports the API version NEXORA uses. NEXORA needs an update.')
  if (err.is_transient || code === 1 || code === 2) return make('unavailable', 'Meta had a temporary problem. NEXORA will try again.')
  if (code === 100 || code === 803) {
    if (/does not exist|cannot be loaded|Unsupported get request/i.test(err.message ?? '')) return make('not_found', `Meta couldn’t find that account, Page or campaign, or this token can’t see it.${metaSays}`)
    return make('invalid', err.error_user_msg ? `Meta refused the request: ${err.error_user_title ? `${err.error_user_title}. ` : ''}${err.error_user_msg}` : 'Meta refused the request as invalid.')
  }
  return make(e.kind, err.error_user_msg ? `Meta refused the request: ${err.error_user_msg}` : e.userMessage)
}

/** Highest use (%) Meta reports in X-Business-Use-Case-Usage / X-Ad-Account-Usage, and minutes until access returns. */
export function usageFromHeaders(h: Headers): { pct: number; regainMinutes: number } {
  let pct = 0
  let regainMinutes = 0
  const buc = h.get('x-business-use-case-usage')
  if (buc) {
    try {
      const parsed = JSON.parse(buc) as Record<string, { call_count?: number; total_cputime?: number; total_time?: number; estimated_time_to_regain_access?: number }[]>
      for (const entries of Object.values(parsed)) {
        for (const u of entries ?? []) {
          pct = Math.max(pct, u.call_count ?? 0, u.total_cputime ?? 0, u.total_time ?? 0)
          regainMinutes = Math.max(regainMinutes, u.estimated_time_to_regain_access ?? 0)
        }
      }
    } catch {
      /* malformed header: ignore */
    }
  }
  const acc = h.get('x-ad-account-usage')
  if (acc) {
    try {
      pct = Math.max(pct, (JSON.parse(acc) as { acc_id_util_pct?: number }).acc_id_util_pct ?? 0)
    } catch {
      /* ignore */
    }
  }
  return { pct, regainMinutes }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Graph API client for one access token. Server-side only: the token goes in the Authorization
 * header (never a URL), with appsecret_proof when the app secret is known (required when the app
 * has "Require App Secret" switched on). Paces itself from Meta's usage headers.
 */
export class MetaClient {
  constructor(
    private readonly accessToken: string,
    private readonly appSecret: string | undefined,
    private readonly opts: { fetch?: FetchLike; log?: (e: LogEntry) => void; base?: string } = {}
  ) {}

  private get base(): string {
    return this.opts.base ?? META_GRAPH
  }

  /** Uses an Instagram login token (Instagram's own Graph host). */
  get onInstagram(): boolean {
    return this.base.startsWith('https://graph.instagram.com/')
  }

  private proof(): Record<string, string> {
    return this.appSecret ? { appsecret_proof: createHmac('sha256', this.appSecret).update(this.accessToken).digest('hex') } : {}
  }

  async get<T>(action: string, path: string, params: Record<string, string | number> = {}): Promise<T> {
    const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), ...this.proof() })
    return this.call<T>(action, 'GET', `${this.base}/${path}?${qs}`, undefined, 3)
  }

  /** Writes are sent once (attempts: 1): Meta may have applied a request that timed out. */
  async post<T>(action: string, path: string, params: Record<string, unknown>): Promise<T> {
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...params, ...this.proof() })) {
      if (v === undefined || v === null) continue
      form.set(k, typeof v === 'string' ? v : JSON.stringify(v))
    }
    return this.call<T>(action, 'POST', `${this.base}/${path}`, form, 1)
  }

  /** JSON write, for the messaging endpoints. Sent once, like every write. */
  async postJson<T>(action: string, path: string, body: Record<string, unknown>): Promise<T> {
    const proof = new URLSearchParams(this.proof()).toString()
    return this.call<T>(action, 'POST', `${this.base}/${path}${proof ? `?${proof}` : ''}`, body, 1)
  }

  /** Multipart upload (videos). The file is streamed from disk (fs.openAsBlob), not held in memory. */
  async upload<T>(action: string, path: string, fields: Record<string, string>, file: { name: string; blob: Blob }): Promise<T> {
    const form = new FormData()
    for (const [k, v] of Object.entries({ ...fields, ...this.proof() })) form.set(k, v)
    form.set('source', file.blob, file.name)
    return this.call<T>(action, 'POST', `${this.base}/${path}`, form, 1, 300_000)
  }

  private async call<T>(action: string, method: 'GET' | 'POST', url: string, body: URLSearchParams | FormData | Record<string, unknown> | undefined, attempts: number, timeoutMs = 30_000): Promise<T> {
    const started = Date.now()
    try {
      const res = await providerRequest<T>(
        { provider: 'Meta', method, url, headers: { authorization: `Bearer ${this.accessToken}` }, body, attempts, timeoutMs },
        this.opts.fetch
      )
      const usage = usageFromHeaders(res.headers)
      this.opts.log?.({ action, ok: true, httpStatus: res.status, durationMs: Date.now() - started })
      // Slow down well before Meta throttles the account.
      if (usage.pct >= 90) await sleep(5_000)
      else if (usage.pct >= 75) await sleep(1_000)
      return res.data
    } catch (e) {
      const err = e instanceof ProviderError ? metaError(e) : e
      this.opts.log?.({ action, ok: false, httpStatus: err instanceof ProviderError ? err.httpStatus : null, durationMs: Date.now() - started, message: err instanceof Error ? err.message : 'failed' })
      throw err
    }
  }

  /** Follows Graph API paging (`paging.next`) up to `max` items. */
  async all<T>(action: string, path: string, params: Record<string, string | number>, max = 2000): Promise<T[]> {
    const out: T[] = []
    let after: string | undefined
    for (let i = 0; i < 50 && out.length < max; i++) {
      const page = await this.get<{ data: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(action, path, { limit: 100, ...params, ...(after ? { after } : {}) })
      out.push(...page.data)
      if (!page.paging?.next || !page.paging.cursors?.after) break
      after = page.paging.cursors.after
    }
    return out.slice(0, max)
  }
}

/**
 * Meta budgets are integers in the currency's smallest unit ("offset"). Most currencies have an
 * offset of 100; these have 1 (Meta's currency list).
 */
const OFFSET_ONE = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND'])
export const currencyOffset = (currency: string) => (OFFSET_ONE.has(currency.toUpperCase()) ? 1 : 100)
export const fromMinor = (v: string | number | null | undefined, currency: string): number | null => (v === null || v === undefined || v === '' ? null : Number(v) / currencyOffset(currency))
export const toMinor = (amount: number, currency: string): number => Math.round(amount * currencyOffset(currency))

/** "act_123" ↔ "123" */
export const actId = (id: string) => (id.startsWith('act_') ? id : `act_${id}`)
