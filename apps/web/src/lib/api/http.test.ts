import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpTransport } from './http'
import { ApiError, isNotAvailable } from './types'

function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HTTP transport', () => {
  it('calls /api/v1 with the session cookie and a JSON body', async () => {
    const fetch = respond(200, { setupRequired: false, authenticated: true, owner: { name: 'Sam', email: 'sam@x.co' } })
    vi.stubGlobal('fetch', fetch)
    await httpTransport.call('auth.login', { email: 'sam@x.co', password: 'pw' })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/api\/v1\/auth\/login$/)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(JSON.parse(String(init.body))).toEqual({ email: 'sam@x.co', password: 'pw' })
  })

  it('puts GET input in the query string and path params in the path', async () => {
    const fetch = respond(200, { items: [], total: 0, page: 2, pageSize: 25 })
    vi.stubGlobal('fetch', fetch)
    await httpTransport.call('automations.runs', { page: 2, pageSize: 25 } as never).catch(() => undefined)
    const [url] = fetch.mock.calls[0] as unknown as [string]
    expect(url).toContain('/api/v1/automations/runs?')
    expect(url).toContain('page=2')
  })

  it('reads the server’s error envelope: message, field errors and code', async () => {
    vi.stubGlobal('fetch', respond(400, { error: { code: 'validation_failed', message: 'Some details are missing.', fieldErrors: { apiKey: 'Required' }, requestId: 'r1' } }))
    const err = (await httpTransport.call('integrations.connect', { kind: 'openai', credentials: {}, settings: {} }).catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.message).toBe('Some details are missing.')
    expect(err.fieldErrors).toEqual({ apiKey: 'Required' })
    expect(err.code).toBe('validation_failed')
  })

  it('recognises features from a later phase (501)', async () => {
    vi.stubGlobal('fetch', respond(501, { error: { code: 'not_available', message: 'This part of NEXORA isn’t available yet.', fieldErrors: {}, requestId: 'r2' } }))
    const err = await httpTransport.call('orders.counts', {}).catch((e: unknown) => e)
    expect(isNotAvailable(err)).toBe(true)
  })

  it('turns a network failure into a plain message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    const err = (await httpTransport.call('auth.status', {}).catch((e: unknown) => e)) as ApiError
    expect(err.status).toBe(0)
    expect(err.message).toMatch(/Can’t reach your NEXORA server/)
  })

  it('rejects responses that don’t match the contract', async () => {
    vi.stubGlobal('fetch', respond(200, { surprise: true }))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const err = (await httpTransport.call('auth.status', {}).catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
  })
})
