import { ProviderError, errorBody, providerRequest, type FetchLike } from '../provider-http'
import type { LogEntry } from '../integration-log.service'

/** Admin API version NEXORA is written and tested against (latest stable, December 2026). */
export const SHOPIFY_API_VERSION = '2026-10'

export interface ShopifyCredentials {
  /** your-store.myshopify.com */
  storeDomain: string
  clientId?: string
  clientSecret?: string
  /** Older custom apps made in the Shopify admin: a permanent shpat_ token. */
  accessToken?: string
}

/** Where the short-lived (24 h) token from the client-credentials grant is kept, encrypted. */
export interface TokenCache {
  get(): Promise<{ value: string; expiresAt: Date | null } | null>
  set(value: string, expiresAt: Date): Promise<void>
  clear(): Promise<void>
}

export interface GraphQLResult<T> {
  data: T
  /** Fields Shopify withheld (protected customer data, missing scopes): their paths. */
  denied: string[]
}

interface GraphQLError {
  message: string
  path?: (string | number)[]
  extensions?: { code?: string }
}

interface GraphQLBody<T> {
  data?: T | null
  errors?: GraphQLError[] | { message?: string } | string
  extensions?: { cost?: { requestedQueryCost?: number; throttleStatus?: { maximumAvailable: number; currentlyAvailable: number; restoreRate: number } } }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Renew the token this long before Shopify's stated expiry. */
const TOKEN_MARGIN_MS = 10 * 60_000

/**
 * Shopify Admin GraphQL API client for one store. Server-side only.
 *
 * Authentication (Shopify, API 2026-10): apps from the Dev Dashboard installed on a store in the
 * same organization use the client-credentials grant — POST /admin/oauth/access_token with
 * client_id, client_secret and grant_type=client_credentials — which returns a token valid for
 * 24 hours (no refresh token: the same request is repeated). Older admin-created custom apps have a
 * permanent shpat_ token instead. Either way the token goes in X-Shopify-Access-Token.
 *
 * Rate limits: Shopify's GraphQL API uses a cost bucket. The client slows down when the bucket runs
 * low and waits out THROTTLED errors, so syncs never hammer the store.
 */
export class ShopifyClient {
  constructor(
    private readonly creds: ShopifyCredentials,
    private readonly cache: TokenCache,
    private readonly opts: { fetch?: FetchLike; log?: (e: LogEntry) => void; baseUrl?: string } = {}
  ) {}

  private get base(): string {
    return this.opts.baseUrl ?? `https://${this.creds.storeDomain}`
  }

  /** A valid access token, fetching a new one when the cached one is missing or about to expire. */
  async token(force = false): Promise<string> {
    if (this.creds.accessToken) return this.creds.accessToken
    if (!force) {
      const cached = await this.cache.get()
      if (cached && (!cached.expiresAt || cached.expiresAt.getTime() - TOKEN_MARGIN_MS > Date.now())) return cached.value
    }
    if (!this.creds.clientId || !this.creds.clientSecret) throw new ProviderError('auth', 'Add the client ID and client secret from your Shopify app.')
    const started = Date.now()
    try {
      const res = await providerRequest<{ access_token?: string; expires_in?: number; scope?: string }>(
        {
          provider: 'Shopify',
          method: 'POST',
          url: `${this.base}/admin/oauth/access_token`,
          body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.creds.clientId, client_secret: this.creds.clientSecret }),
          timeoutMs: 15_000
        },
        this.opts.fetch
      )
      const token = res.data?.access_token
      if (!token) throw new ProviderError('invalid', 'Shopify answered without an access token.', res.status)
      const seconds = typeof res.data.expires_in === 'number' && res.data.expires_in > 0 ? res.data.expires_in : 86_399
      await this.cache.set(token, new Date(Date.now() + seconds * 1000))
      this.opts.log?.({ action: 'shopify.token', ok: true, httpStatus: res.status, durationMs: Date.now() - started, message: 'Got a new access token' })
      return token
    } catch (e) {
      const err = e instanceof ProviderError ? tokenError(e) : e
      this.opts.log?.({ action: 'shopify.token', ok: false, httpStatus: err instanceof ProviderError ? err.httpStatus : null, durationMs: Date.now() - started, message: err instanceof Error ? err.message : 'failed' })
      throw err
    }
  }

  /**
   * Runs one GraphQL operation. `action` names it in the integration history. Writes pass
   * attempts: 1 — a mutation is never repeated blindly after a timeout.
   */
  async graphql<T>(action: string, query: string, variables: Record<string, unknown> = {}, opts: { attempts?: number } = {}): Promise<GraphQLResult<T>> {
    const started = Date.now()
    let retriedAuth = false
    for (let throttled = 0; ; ) {
      let body: GraphQLBody<T>
      let status: number
      try {
        const token = await this.token()
        const res = await providerRequest<GraphQLBody<T>>(
          {
            provider: 'Shopify',
            method: 'POST',
            url: `${this.base}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
            headers: { 'x-shopify-access-token': token },
            body: { query, variables },
            attempts: opts.attempts ?? 3,
            timeoutMs: 30_000
          },
          this.opts.fetch
        )
        body = res.data ?? {}
        status = res.status
      } catch (e) {
        // A cached token Shopify no longer accepts (app reinstalled, secret rotated): get a new one once.
        if (e instanceof ProviderError && e.httpStatus === 401 && !retriedAuth && !this.creds.accessToken) {
          retriedAuth = true
          await this.cache.clear()
          continue
        }
        const err = e instanceof ProviderError ? graphqlHttpError(e) : e
        this.opts.log?.({ action, ok: false, httpStatus: err instanceof ProviderError ? err.httpStatus : null, durationMs: Date.now() - started, message: err instanceof Error ? err.message : 'failed' })
        throw err
      }

      const errors = Array.isArray(body.errors) ? body.errors : body.errors ? [{ message: typeof body.errors === 'string' ? body.errors : (body.errors.message ?? 'error') }] : []
      if (errors.some((x) => x.extensions?.code === 'THROTTLED') && throttled < 5) {
        throttled++
        await sleep(this.waitFor(body, 1000 * throttled))
        continue
      }
      await this.pace(body)

      const denied = errors.filter((x) => x.extensions?.code === 'ACCESS_DENIED').map((x) => (x.path ?? []).join('.'))
      const other = errors.filter((x) => x.extensions?.code !== 'ACCESS_DENIED')
      if (!body.data || other.length) {
        const all = [...other, ...errors.filter((x) => x.extensions?.code === 'ACCESS_DENIED')]
        const err = !body.data && denied.length
          ? new ProviderError('permission', 'Your Shopify app doesn’t have permission for this. Check the access it was given.', status, all.map((x) => x.message).join('; '))
          : new ProviderError('invalid', 'Shopify couldn’t process the request.', status, all.map((x) => x.message).join('; ').slice(0, 400))
        this.opts.log?.({ action, ok: false, httpStatus: status, durationMs: Date.now() - started, message: err.detail ? `${err.userMessage} (${err.detail})`.slice(0, 500) : err.userMessage })
        throw err
      }
      this.opts.log?.({ action, ok: true, httpStatus: status, durationMs: Date.now() - started, message: denied.length ? `Some details withheld by Shopify: ${denied.slice(0, 3).join(', ')}` : '' })
      return { data: body.data, denied }
    }
  }

  /** Slow down before the bucket is empty, so the next request isn't throttled. */
  private async pace(body: GraphQLBody<unknown>): Promise<void> {
    const t = body.extensions?.cost?.throttleStatus
    if (!t || t.currentlyAvailable >= 200) return
    await sleep(Math.min(((200 - t.currentlyAvailable) / Math.max(t.restoreRate, 1)) * 1000, 10_000))
  }

  private waitFor(body: GraphQLBody<unknown>, fallback: number): number {
    const c = body.extensions?.cost
    if (!c?.throttleStatus || !c.requestedQueryCost) return fallback
    const missing = c.requestedQueryCost - c.throttleStatus.currentlyAvailable
    return Math.min(Math.max((missing / Math.max(c.throttleStatus.restoreRate, 1)) * 1000, 250), 15_000)
  }
}

/** Shopify's token endpoint errors, in plain language. */
function tokenError(e: ProviderError): ProviderError {
  const b = errorBody(e) as { error?: string; error_description?: string } | string | undefined
  const code = typeof b === 'object' && b ? (b.error ?? '') : typeof b === 'string' ? b : ''
  const detail = `${e.detail} ${typeof b === 'object' && b ? `${b.error ?? ''} ${b.error_description ?? ''}` : ''}`.trim()
  if (/shop_not_permitted/i.test(code) || /shop_not_permitted/i.test(detail))
    return new ProviderError('permission', 'Shopify says this app and store belong to different organizations. Create the app in the same Shopify organization as your store.', e.httpStatus, detail)
  if (/invalid_client|unauthorized_client/i.test(code) || e.httpStatus === 401)
    return new ProviderError('auth', 'Shopify didn’t accept the client ID or client secret. Copy them again from your app’s Settings.', e.httpStatus, detail)
  if (e.httpStatus === 404) return new ProviderError('not_found', 'Shopify couldn’t find this store address. Check that it ends in .myshopify.com and that the app is installed.', 404, detail)
  if (e.httpStatus === 400) return new ProviderError('auth', 'Shopify refused the sign-in. Make sure the app is installed on this store.', 400, detail)
  return e
}

function graphqlHttpError(e: ProviderError): ProviderError {
  if (e.httpStatus === 401) return new ProviderError('auth', 'Shopify didn’t accept NEXORA’s access. Check the app is still installed, then test the connection.', 401, e.detail)
  if (e.httpStatus === 402) return new ProviderError('permission', 'This Shopify store is paused or has an unpaid bill, so Shopify is refusing requests.', 402, e.detail)
  if (e.httpStatus === 403) return new ProviderError('permission', 'Shopify refused this: the app is missing a permission, or protected customer data access hasn’t been granted.', 403, e.detail)
  if (e.httpStatus === 404) return new ProviderError('not_found', 'Shopify couldn’t find this store. Check the store address.', 404, e.detail)
  if (e.httpStatus === 423) return new ProviderError('permission', 'This Shopify store is locked, so Shopify is refusing requests.', 423, e.detail)
  return e
}

/** gid://shopify/Order/123 → "123" */
export function legacyId(gid: string | null | undefined): string | null {
  if (!gid) return null
  const m = /\/(\d+)(\?.*)?$/.exec(gid)
  return m ? m[1]! : null
}
