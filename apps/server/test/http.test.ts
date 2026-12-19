import { contract, SERVER_ENDPOINTS, type EndpointId } from '@nexora/shared'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { INTERNAL_TOKEN, ORIGIN, startApp, type TestApp } from './support/app'

/**
 * The HTTP security layers, with no database behind the api: these must hold even when MySQL is
 * down, and none of them may need it.
 */
let t: TestApp
beforeAll(async () => {
  t = await startApp()
})
afterAll(async () => {
  await t.close()
})

function expectEnvelope(body: unknown, code: string) {
  const b = body as { error: { code: string; message: string; requestId: string; fieldErrors: object } }
  expect(b.error.code).toBe(code)
  expect(typeof b.error.message).toBe('string')
  expect(b.error.requestId).toMatch(/.{8,}/)
  expect(JSON.stringify(b)).not.toMatch(/stack|at \w+ \(|\.ts:\d+|prisma|mysql:\/\//i)
}

describe('errors', () => {
  test('unknown address: 404 in the standard envelope', async () => {
    const r = await t.http.get('/api/v1/nothing-here')
    expect(r.status).toBe(404)
    expectEnvelope(r.body, 'not_found')
  })

  test('the endpoints of Phase 5 exist and need a sign-in', async () => {
    for (const path of ['/api/v1/analytics/report', '/api/v1/dashboard/summary', '/api/v1/inbox/conversations', '/api/v1/reports', '/api/v1/assistant/threads', '/api/v1/ai/usage']) {
      const r = await t.http.get(path)
      expect(r.status, path).toBe(401)
      expectEnvelope(r.body, 'unauthenticated')
    }
    expect((await t.http.post('/api/v1/whatsapp/baileys/accounts').set('origin', ORIGIN).send({})).status).toBe(401)
  })

  test('validation failures name the fields', async () => {
    const r = await t.http.post('/api/v1/auth/login').set('origin', ORIGIN).send({ email: 'not-an-email' })
    expect(r.status).toBe(400)
    expectEnvelope(r.body, 'validation_failed')
    expect(Object.keys(r.body.error.fieldErrors).sort()).toEqual(['email', 'password'])
  })

  test('malformed JSON and oversized bodies are refused cleanly', async () => {
    const bad = await t.http.post('/api/v1/auth/login').set('origin', ORIGIN).set('content-type', 'application/json').send('{oops')
    expect(bad.status).toBe(400)
    expectEnvelope(bad.body, 'validation_failed')
    const big = await t.http.post('/api/v1/auth/login').set('origin', ORIGIN).send({ email: 'a@b.co', password: 'x'.repeat(200_000) })
    expect(big.status).toBe(413)
    expectEnvelope(big.body, 'payload_too_large')
  })

  test('database outage: 503 unavailable, not a stack trace', async () => {
    const r = await t.http.get('/api/v1/auth/status')
    expect(r.status).toBe(503)
    expectEnvelope(r.body, 'unavailable')
    const health = await t.http.get('/api/v1/health')
    expect(health.status).toBe(503)
    expect(health.body).toEqual({ ok: false, app: 'nexora', mode: 'local' })
  }, 20_000)
})

describe('authentication and authorisation', () => {
  test('protected endpoints need a session', async () => {
    for (const id of ['business.get', 'integrations.list', 'automations.list', 'system.status'] as const) {
      const r = await t.http.get(`/api/v1${contract[id].path}`)
      expect(r.status, id).toBe(401)
      expectEnvelope(r.body, 'unauthenticated')
    }
    const w = await t.http.put('/api/v1/business').set('origin', ORIGIN).send({})
    expect(w.status).toBe(401)
  })

  test('a made-up session cookie is not accepted', async () => {
    // Resolving the cookie needs the database, which is down here: the request must still fail closed.
    const r = await t.http.get('/api/v1/business').set('cookie', 'nexora_session=forged-value-forged-value-forged')
    expect([401, 503]).toContain(r.status)
  })
})

describe('cross-site protection', () => {
  test('writes from another site are refused', async () => {
    const r = await t.http.post('/api/v1/auth/login').set('origin', 'https://evil.example').send({ email: 'a@b.co', password: 'x' })
    expect(r.status).toBe(403)
    expectEnvelope(r.body, 'forbidden')
  })

  test('form posts (no CORS preflight) are refused', async () => {
    const r = await t.http.post('/api/v1/auth/login').set('origin', ORIGIN).type('form').send('email=a@b.co&password=x')
    expect(r.status).toBe(415)
  })

  test('CORS allows only NEXORA’s own origin, with credentials', async () => {
    const ok = await t.http.options('/api/v1/auth/login').set('origin', ORIGIN).set('access-control-request-method', 'POST')
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(ok.headers['access-control-allow-credentials']).toBe('true')
    const evil = await t.http.options('/api/v1/auth/login').set('origin', 'https://evil.example').set('access-control-request-method', 'POST')
    expect(evil.headers['access-control-allow-origin']).toBeUndefined()
  })

  test('security headers are set and responses are not cached', async () => {
    const r = await t.http.get('/api/v1/nothing-here')
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(r.headers['cache-control']).toBe('no-store')
    expect(r.headers['x-powered-by']).toBeUndefined()
    expect(r.headers['x-request-id']).toBeTruthy()
  })

  test('the internal wake route needs the shared token', async () => {
    const none = await t.http.post('/api/v1/internal/events/wake')
    expect(none.status).toBe(403)
    const wrong = await t.http.post('/api/v1/internal/events/wake').set('authorization', 'Bearer nope')
    expect(wrong.status).toBe(403)
    const right = await t.http.post('/api/v1/internal/events/wake').set('authorization', `Bearer ${INTERNAL_TOKEN}`)
    expect(right.status).toBe(204)
  })
})

describe('API documentation', () => {
  test('OpenAPI lists every contract endpoint and marks the ones not built yet', async () => {
    const r = await t.http.get('/api/v1/openapi.json')
    expect(r.status).toBe(200)
    const ops = Object.values(r.body.paths as Record<string, Record<string, { operationId: string; 'x-available': boolean }>>).flatMap((p) => Object.values(p))
    expect(ops.map((o) => o.operationId).sort()).toEqual(Object.keys(contract).sort())
    expect(ops.filter((o) => o['x-available'] !== SERVER_ENDPOINTS.has(o.operationId as EndpointId))).toEqual([])
    expect(ops.find((o) => o.operationId === 'auth.login')?.['x-available']).toBe(true)
    // Secrets never appear as response fields.
    expect(JSON.stringify(r.body.components ?? {})).not.toMatch(/ciphertext|passwordHash|tokenHash/)
  })

  test('Swagger UI is served in development', async () => {
    const r = await t.http.get('/api/docs/')
    expect(r.status).toBe(200)
    expect(r.text).toContain('swagger-ui-bundle.js')
  })
})
