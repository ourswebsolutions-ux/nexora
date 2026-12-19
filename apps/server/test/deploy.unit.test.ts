import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import request from 'supertest'
import { afterAll, describe, expect, test } from 'vitest'
import { isLoopback, loadConfig } from '../src/config/env'
import { serveWeb, webCsp } from '../src/core/web'
import { SystemController } from '../src/system/system.controller'

const base = { DATABASE_URL: 'mysql://u:p@127.0.0.1:1/nexora', NEXORA_MASTER_KEY: Buffer.alloc(32, 1).toString('base64'), INTERNAL_TOKEN: 'x'.repeat(32) }

describe('VPS and local mode configuration', () => {
  test('a VPS needs https and secure cookies', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'https://nexora.example.com' })
    expect(c).toMatchObject({ mode: 'vps', cookieSecure: true, webhookBase: 'https://nexora.example.com' })
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://nexora.example.com' })).toThrow(/https/)
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'https://nexora.example.com', COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/)
  })

  test('local mode may use plain http, but only at this computer’s own address', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://127.0.0.1:4000', NEXORA_MODE: 'local' })
    expect(c).toMatchObject({ mode: 'local', cookieSecure: false, webhookBase: null })
    expect(loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://localhost:4000', NEXORA_MODE: 'local' }).mode).toBe('local')
    // It must be asked for: a production server on plain http by accident still refuses to start.
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://127.0.0.1:4000' })).toThrow(/NEXORA_MODE=local/)
    // In development the mode still follows the address.
    expect(loadConfig({ ...base, PUBLIC_URL: 'http://127.0.0.1:3100' }).mode).toBe('local')
    // A LAN address is reachable by others: no plain http.
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://192.168.1.20:4000', NEXORA_MODE: 'local' })).toThrow(/https/)
    // Calling a loopback server "vps" doesn't make plain http acceptable either.
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'http://127.0.0.1:4000', NEXORA_MODE: 'vps' })).toThrow(/https/)
  })

  test('loopback addresses', () => {
    for (const h of ['localhost', 'app.localhost', '127.0.0.1', '127.8.9.10', '[::1]', '::1']) expect(isLoopback(h), h).toBe(true)
    for (const h of ['nexora.example.com', '10.0.0.2', '192.168.1.5', '127.0.0.1.example.com', 'localhost.example.com']) expect(isLoopback(h), h).toBe(false)
  })
})

describe('the web app served by the api (local mode)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nexora-web-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  for (const [f, body] of [
    ['index.html', '<h1>home</h1>'],
    ['orders/index.html', '<h1>orders</h1>'],
    ['404.html', '<h1>missing</h1>'],
    ['_next/static/chunks/app.js', 'console.log(1)']
  ] as const) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    writeFileSync(path.join(dir, f), body)
  }
  const app = express()
  app.use(serveWeb(dir, 'http://127.0.0.1:4000'))
  app.use((_req, res) => res.status(418).send('api'))
  const http = request(app)

  test('pages, trailing slashes, 404 page and caching', async () => {
    const home = await http.get('/')
    expect(home.status).toBe(200)
    expect(home.text).toContain('home')
    expect(home.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(home.headers['content-security-policy']).toContain('connect-src \'self\' ws://127.0.0.1:4000')
    expect(home.headers['x-frame-options']).toBe('DENY')
    expect(home.headers['cache-control']).toBe('no-cache')
    expect((await http.get('/orders/')).text).toContain('orders')
    expect((await http.get('/orders')).status).toBe(301)
    const missing = await http.get('/nothing-here/')
    expect(missing.status).toBe(404)
    expect(missing.text).toContain('missing')
    expect((await http.get('/_next/static/chunks/app.js')).headers['cache-control']).toContain('immutable')
  })

  test('never answers for the api, never leaves its folder', async () => {
    expect((await http.get('/api/v1/health')).status).toBe(418)
    expect((await http.post('/')).status).toBe(418)
    const escape = await http.get('/..%2f..%2fetc%2fpasswd')
    expect([403, 404]).toContain(escape.status)
    expect(escape.text).not.toContain('root:')
  })

  test('refuses to start without a built web app', () => {
    expect(() => serveWeb(path.join(dir, 'orders', 'nope'), 'http://127.0.0.1:4000')).toThrow(/index.html/)
  })

  test('Caddy on a VPS sends the same security policy', () => {
    const caddy = readFileSync(fileURLToPath(new URL('../../../infra/docker/Caddyfile', import.meta.url)), 'utf8')
    const line = /Content-Security-Policy "([^"]+)"/.exec(caddy)![1]!
    expect(line).toBe(webCsp('https://nexora.example.com').replace('wss://nexora.example.com', 'wss://{$NEXORA_DOMAIN}'))
  })
})

describe('system status checks of the public address', () => {
  const controller = (config: object, ok: boolean) => {
    const calls: string[] = []
    const c = new SystemController(
      { $queryRaw: async () => 1, systemSetting: { findUnique: async ({ where }: { where: { key: string } }) => (where.key === 'backup.last' ? { value: { at: '2026-12-15T03:15:00Z', ok: true, detail: '3 files', bytes: 9378 } } : null) }, integration: { findMany: async () => [{ kind: 'shopify', status: 'error', lastError: 'Shopify refused the key.' }, { kind: 'openai', status: 'connected', lastError: null }] } } as never,
      { stats: async () => [] } as never,
      {} as never,
      config as never,
      { warn: () => {}, error: () => {} } as never
    )
    c.fetchImpl = (async (url: string) => {
      calls.push(url)
      return new Response(url.endsWith('/') ? '<html>' : '{"ok":true}', { status: ok ? 200 : 502, headers: { 'content-type': url.endsWith('/') ? 'text/html' : 'application/json' } })
    }) as typeof fetch
    return { c, calls }
  }

  test('on a VPS: the web app and the webhook address are checked once a minute', async () => {
    const { c, calls } = controller({ mode: 'vps', PUBLIC_URL: 'https://nexora.example.com', webhookBase: 'https://nexora.example.com' }, true)
    const s = await c.status()
    expect(s).toMatchObject({ mode: 'vps', web: { state: 'ok' }, webhooks: { state: 'ok', address: 'https://nexora.example.com/api/v1/webhooks/' } })
    expect(s.integrations).toEqual({ connected: 1, problems: [{ kind: 'shopify', name: 'Shopify', error: 'Shopify refused the key.' }] })
    expect(s.backup).toEqual({ at: '2026-12-15T03:15:00Z', ok: true, detail: '3 files', bytes: 9378 })
    await c.status()
    expect(calls).toEqual(['https://nexora.example.com/', 'https://nexora.example.com/api/v1/health'])
  })

  test('a public address that doesn’t answer is reported, in words', async () => {
    const { c } = controller({ mode: 'vps', PUBLIC_URL: 'https://nexora.example.com', webhookBase: 'https://nexora.example.com' }, false)
    const s = await c.status()
    expect(s.web?.state).toBe('error')
    expect(s.web?.detail).toContain('DNS')
    expect(s.webhooks?.state).toBe('error')
  })

  test('in local mode nothing outside is contacted, and the limits are said', async () => {
    const { c, calls } = controller({ mode: 'local', PUBLIC_URL: 'http://127.0.0.1:4000', webhookBase: null, WEB_DIR: '/app/web' }, true)
    const s = await c.status()
    expect(s).toMatchObject({ mode: 'local', web: { state: 'ok' }, webhooks: { state: 'none', address: null } })
    expect(s.webhooks?.detail).toContain('5 minutes')
    expect(calls).toEqual([])
  })
})
