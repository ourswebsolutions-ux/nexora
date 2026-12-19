/**
 * The one way NEXORA talks to outside APIs (Shopify, Meta, …): server-side only, with a timeout,
 * bounded retries with backoff for temporary failures, honouring Retry-After, and errors turned
 * into plain language for the owner. Tokens travel in headers built by the caller and are never
 * logged: only the method, host, path and status are.
 */

export type ProviderErrorKind =
  /** The key or token was refused. Fix: replace the key. */
  | 'auth'
  /** The key works but lacks a permission. */
  | 'permission'
  /** Too many requests; retried automatically, reported only if it persists. */
  | 'rate_limited'
  /** The provider is down or timed out. Temporary. */
  | 'unavailable'
  /** The request was refused as invalid (bad id, unsupported operation). Not retried. */
  | 'invalid'
  /** Not found (e.g. wrong store address). */
  | 'not_found'
  /** The network failed before an answer came back. */
  | 'network'

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    /** Plain language, safe to show the owner. */
    readonly userMessage: string,
    readonly httpStatus: number | null = null,
    /** Technical detail for logs (never contains secrets). */
    readonly detail = ''
  ) {
    super(userMessage)
    this.name = 'ProviderError'
  }

  get retryable(): boolean {
    return this.kind === 'rate_limited' || this.kind === 'unavailable' || this.kind === 'network'
  }
}

export interface ProviderRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  url: string
  headers?: Record<string, string>
  /** JSON body, URLSearchParams for form-encoded requests, or FormData for file uploads. */
  body?: unknown
  timeoutMs?: number
  /** Total attempts for temporary failures (network, 429, 5xx). Writes that aren't idempotent pass 1. */
  attempts?: number
  /** Provider name used in messages, e.g. "Shopify". */
  provider: string
}

export interface ProviderResponse<T = unknown> {
  status: number
  headers: Headers
  data: T
  durationMs: number
}

/** Seam for tests: a fake fetch replaces the network. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function retryAfterMs(h: Headers): number | null {
  const v = h.get('retry-after')
  if (!v) return null
  const s = Number(v)
  if (Number.isFinite(s)) return Math.min(s * 1000, 30_000)
  const at = Date.parse(v)
  return Number.isFinite(at) ? Math.min(Math.max(at - Date.now(), 0), 30_000) : null
}

/** Safe description of a URL for logs: host and path, never the query string (it may hold tokens). */
export function describeUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`
  } catch {
    return '(invalid url)'
  }
}

export function errorForStatus(provider: string, status: number, detail = ''): ProviderError {
  if (status === 401) return new ProviderError('auth', `${provider} didn’t accept the key. Check it or paste a new one.`, status, detail)
  if (status === 403) return new ProviderError('permission', `${provider} refused this: the app is missing a permission.`, status, detail)
  if (status === 404) return new ProviderError('not_found', `${provider} couldn’t find that. Check the address or ID.`, status, detail)
  if (status === 429) return new ProviderError('rate_limited', `${provider} is limiting requests right now. NEXORA will try again shortly.`, status, detail)
  if (status >= 500) return new ProviderError('unavailable', `${provider} isn’t responding properly right now. NEXORA will try again.`, status, detail)
  return new ProviderError('invalid', `${provider} refused the request.`, status, detail)
}

export async function providerRequest<T = unknown>(req: ProviderRequest, fetchImpl: FetchLike = fetch): Promise<ProviderResponse<T>> {
  const attempts = Math.max(1, req.attempts ?? 3)
  const started = Date.now()
  let last: ProviderError | null = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'NEXORA/1.0', ...req.headers }
    let body: string | FormData | undefined
    if (req.body instanceof FormData) {
      // fetch sets the multipart boundary itself.
      body = req.body
    } else if (req.body instanceof URLSearchParams) {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      body = req.body.toString()
    } else if (req.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(req.body)
    }
    let res: Response
    try {
      res = await fetchImpl(req.url, { method: req.method, headers, body, signal: AbortSignal.timeout(req.timeoutMs ?? 20_000), redirect: 'error' })
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
      last = new ProviderError(
        timeout ? 'unavailable' : 'network',
        timeout ? `${req.provider} took too long to answer.` : `NEXORA couldn’t reach ${req.provider}. Check this server’s internet connection.`,
        null,
        `${req.method} ${describeUrl(req.url)}: ${err instanceof Error ? err.message : String(err)}`
      )
      if (attempt < attempts) await sleep(backoff(attempt))
      continue
    }
    const text = await res.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    if (res.ok) return { status: res.status, headers: res.headers, data: data as T, durationMs: Date.now() - started }
    last = errorForStatus(req.provider, res.status, `${req.method} ${describeUrl(req.url)} → ${res.status}`)
    ;(last as ProviderError & { body?: unknown }).body = data
    if (!last.retryable || attempt >= attempts) break
    await sleep(retryAfterMs(res.headers) ?? backoff(attempt))
  }
  throw last ?? new ProviderError('network', `NEXORA couldn’t reach ${req.provider}.`)
}

/** 0.5 s, 1 s, 2 s, … capped at 8 s, with jitter so retries don't line up. */
export function backoff(attempt: number): number {
  const base = Math.min(500 * 2 ** (attempt - 1), 8_000)
  return base / 2 + Math.random() * (base / 2)
}

/** The response body of a failed request, when the provider sent one (for provider-specific errors). */
export function errorBody(e: ProviderError): unknown {
  return (e as ProviderError & { body?: unknown }).body
}
