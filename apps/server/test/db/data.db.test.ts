import { AUTOMATIONS, automationDef } from '@nexora/shared'
import { Vault, keyringFromConfig } from '@nexora/vault'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { AiService } from '../../src/ai/ai.service'
import { hashPassword } from '../../src/auth/password'
import { VAULT } from '../../src/core/providers'
import { CredentialsService, credentialContext } from '../../src/integrations/credentials.service'
import { startApp, type TestApp } from '../support/app'
import { FakeAi } from '../support/fake-ai'
import { createTestDatabase, hasDatabase, type TestDatabase } from '../support/db'

const OPENAI_KEY = 'sk-test-0123456789-SECRET-abcdef'
const SHOPIFY_SECRET = 'shpss_secret_value_9f8e7d6c5b4a'

describe.skipIf(!hasDatabase)('business data, credentials and isolation (MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  let owner: ReturnType<TestApp['browser']>
  let rival: ReturnType<TestApp['browser']>
  let businessA = ''
  let businessB = ''

  beforeAll(async () => {
    db = await createTestDatabase()
    t = await startApp({ DATABASE_URL: db.url })
    // No test talks to a real AI provider: this SIMULATED one refuses the keys used here.
    t.app.get(AiService).fetchImpl = new FakeAi().fetch
    owner = t.browser()
    const r = await owner.post('/api/v1/auth/setup').send({ businessName: 'Lumen Home', ownerName: 'Sam', email: 'sam@lumen.example', password: 'owner passphrase 1', currency: 'USD', timezone: 'UTC', country: 'US' })
    expect(r.status).toBe(200)
    businessA = (await t.db.business.findFirstOrThrow()).id
    // A second business, as a future SaaS tenant would be: created directly, then signed in normally.
    const b = await t.db.business.create({ data: { name: 'Rival Goods', currency: 'EUR', timezone: 'UTC', country: 'DE' } })
    businessB = b.id
    await t.db.user.create({ data: { businessId: b.id, email: 'rival@rival.example', name: 'Riv', role: 'OWNER', passwordHash: await hashPassword('rival passphrase 1') } })
    rival = t.browser()
    expect((await rival.post('/api/v1/auth/login').send({ email: 'rival@rival.example', password: 'rival passphrase 1' })).status).toBe(200)
  })
  afterAll(async () => {
    await t?.close()
    await db?.drop()
  })

  test('business profile and preferences round-trip, with an audit entry', async () => {
    const before = await owner.get('/api/v1/business')
    expect(before.body.name).toBe('Lumen Home')
    const upd = await owner.put('/api/v1/business').send({ ...before.body, supportEmail: 'help@lumen.example', website: 'lumen.example' })
    expect(upd.status).toBe(200)
    expect((await owner.get('/api/v1/business')).body.supportEmail).toBe('help@lumen.example')
    expect((await rival.get('/api/v1/business')).body.name).toBe('Rival Goods')
    const audit = await t.db.auditLog.findFirst({ where: { action: 'business.updated', businessId: businessA } })
    expect(audit).not.toBeNull()

    const prefs = await owner.get('/api/v1/preferences')
    expect(prefs.status).toBe(200)
    const changed = await owner.put('/api/v1/preferences').send({ ...prefs.body, theme: 'dark' })
    expect(changed.status).toBe(200)
    expect((await owner.get('/api/v1/preferences')).body.theme).toBe('dark')
  })

  test('saving keys: encrypted at rest, never returned, shown only as a masked hint', async () => {
    const r = await owner.post('/api/v1/integrations/openai/connect').send({ kind: 'openai', credentials: { apiKey: OPENAI_KEY }, settings: { model: 'gpt-5-mini' } })
    expect(r.status).toBe(200)
    expect(r.body.status).toBe('error') // saved, checked and refused by the (simulated) provider
    expect(r.body.credentials.apiKey).toMatchObject({ configured: true, hint: '…cdef' })
    expect(JSON.stringify(r.body)).not.toContain(OPENAI_KEY)
    const list = await owner.get('/api/v1/integrations')
    expect(JSON.stringify(list.body)).not.toContain(OPENAI_KEY)

    const row = await t.db.credential.findFirstOrThrow({ where: { name: 'apiKey', integration: { businessId: businessA, kind: 'openai' } } })
    expect(Buffer.from(row.ciphertext).toString('latin1')).not.toContain(OPENAI_KEY.slice(3, 20))
    expect(row.keyVersion).toBe(1)
    // The server can still read it for the provider call (Phase 3).
    expect(await t.app.get(CredentialsService).reveal(businessA, 'openai')).toEqual({ apiKey: OPENAI_KEY })
  })

  test('ciphertext is bound to its business, integration and field', async () => {
    const vault = t.app.get<Vault>(VAULT)
    const row = await t.db.credential.findFirstOrThrow({ where: { name: 'apiKey', integration: { businessId: businessA } } })
    expect(() => vault.decrypt(row.ciphertext, credentialContext(businessB, 'openai', 'apiKey'))).toThrow()
    expect(() => vault.decrypt(row.ciphertext, credentialContext(businessA, 'gemini', 'apiKey'))).toThrow()
    // A different master key cannot read it either.
    const other = new Vault(keyringFromConfig(Buffer.alloc(32, 7).toString('base64')))
    expect(() => other.decrypt(row.ciphertext, credentialContext(businessA, 'openai', 'apiKey'))).toThrow()
  })

  test('saving again with a blank secret keeps the stored one; a new value replaces it', async () => {
    const keep = await owner.post('/api/v1/integrations/openai/connect').send({ kind: 'openai', credentials: { apiKey: '' }, settings: { model: 'gpt-5' } })
    expect(keep.status).toBe(200)
    expect(keep.body.settings.model).toBe('gpt-5')
    expect(await t.app.get(CredentialsService).reveal(businessA, 'openai')).toEqual({ apiKey: OPENAI_KEY })
    const replaced = await owner.post('/api/v1/integrations/openai/connect').send({ kind: 'openai', credentials: { apiKey: 'sk-replacement-key-000000000WXYZ' } })
    expect(replaced.body.credentials.apiKey.hint).toBe('…WXYZ')
    const audit = await t.db.auditLog.findMany({ where: { businessId: businessA, action: { startsWith: 'credentials.' } } })
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['credentials.saved', 'credentials.updated']))
    expect(JSON.stringify(audit)).not.toMatch(/sk-replacement|sk-test/)
  })

  test('validation: required fields, unknown options, Shopify store address', async () => {
    const noKey = await owner.post('/api/v1/integrations/gemini/connect').send({ kind: 'gemini', credentials: {} })
    expect(noKey.status).toBe(400)
    expect(noKey.body.error.fieldErrors.apiKey).toBeTruthy()
    const badModel = await owner.post('/api/v1/integrations/gemini/connect').send({ kind: 'gemini', credentials: { apiKey: 'AIza-test-key-123456' }, settings: { model: 'not a model!' } })
    expect(badModel.status).toBe(400)
    const shop = await owner
      .post('/api/v1/integrations/shopify/connect')
      .send({ kind: 'shopify', credentials: { clientSecret: SHOPIFY_SECRET, accessToken: 'shpat_0123456789abcdef' }, settings: { storeDomain: 'evil.example.com' } })
    expect(shop.status).toBe(400)
    expect(shop.body.error.fieldErrors.storeDomain).toBeTruthy()
  })

  test('saved-but-unchecked keys do not unlock automations (Phase 3 verifies them)', async () => {
    const list = await owner.get('/api/v1/automations')
    expect(list.status).toBe(200)
    // Only automations that never contact customers or spend money start on (importing orders, problem alerts).
    expect(list.body.every((a: { key: string; enabled: boolean }) => a.enabled === !!automationDef(a.key)?.startsOn)).toBe(true)
    const needsAi = AUTOMATIONS.find((a) => a.requires.some((group) => group.includes('openai')))!
    const r = await owner.put(`/api/v1/automations/${needsAi.key}/enabled`).send({ key: needsAi.key, enabled: true })
    expect(r.status).toBe(409)
    const free = AUTOMATIONS.find((a) => a.requires.length === 0)
    if (free) expect((await owner.put(`/api/v1/automations/${free.key}/enabled`).send({ key: free.key, enabled: true })).status).toBe(200)
  })

  test('disconnect removes the stored secrets and is audited', async () => {
    const r = await owner.post('/api/v1/integrations/openai/disconnect').send({ kind: 'openai' })
    expect(r.status).toBe(200)
    expect(r.body.status).toBe('disconnected')
    expect(await t.db.credential.count({ where: { integration: { businessId: businessA, kind: 'openai' } } })).toBe(0)
    expect(await t.db.auditLog.count({ where: { businessId: businessA, action: 'integration.disconnected' } })).toBe(1)
  })

  test('another business sees and changes none of this business’s data', async () => {
    await owner.post('/api/v1/integrations/gemini/connect').send({ kind: 'gemini', credentials: { apiKey: 'AIza-owner-key-abcdefgh' } })
    const theirs = await rival.get('/api/v1/integrations')
    expect(theirs.body.find((i: { kind: string }) => i.kind === 'gemini').credentials.apiKey.configured).toBe(false)

    const item = await owner.post('/api/v1/ai/knowledge').send({ kind: 'policy', title: 'Returns', content: 'Within 14 days of delivery.' })
    expect(item.status).toBe(200)
    expect((await rival.get('/api/v1/ai/knowledge')).body).toEqual([])
    const edit = await rival.put(`/api/v1/ai/knowledge/${item.body.id}`).send({ id: item.body.id, kind: 'policy', title: 'Hacked', content: 'Hacked content' })
    expect(edit.status).toBe(404)
    const del = await rival.delete(`/api/v1/ai/knowledge/${item.body.id}`)
    expect(del.status).toBe(404)
    expect((await owner.get('/api/v1/ai/knowledge')).body[0].title).toBe('Returns')

    await rival.put('/api/v1/ads/guard').send({ ...(await rival.get('/api/v1/ads/guard')).body, dailyCap: 50, monthlyCap: 1000 })
    expect((await owner.get('/api/v1/ads/guard')).body.dailyCap).toBe(0)
  })

  test('settings documents validate their input', async () => {
    const g = (await owner.get('/api/v1/ads/guard')).body
    const bad = await owner.put('/api/v1/ads/guard').send({ ...g, dailyCap: 500, monthlyCap: 100 })
    expect(bad.status).toBe(400)
    const n = (await owner.get('/api/v1/notifications/settings')).body
    expect((await owner.put('/api/v1/notifications/settings').send(n)).status).toBe(200)
    const ai = (await owner.get('/api/v1/ai/settings')).body
    expect((await owner.put('/api/v1/ai/settings').send({ ...ai, languages: [] })).status).toBe(400)
  })

  test('changes are written to the live-update outbox for that business only', async () => {
    const events = await t.db.domainEvent.findMany({ where: { type: 'integration.changed' } })
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((e) => e.businessId === businessA)).toBe(true)
  })

  test('system status reports the database and queues', async () => {
    const r = await owner.get('/api/v1/system/status')
    expect(r.status).toBe(200)
    expect(r.body.database).toBe('ok')
    expect(r.body.worker.online).toBe(false)
    expect(r.body.queues[0]).toMatchObject({ name: 'messages' })
    // The test server runs at localhost: local mode, no public address, nothing fetched from outside.
    expect(r.body).toMatchObject({ mode: 'local', web: { state: 'unknown' }, webhooks: { state: 'none', address: null } })
    expect(r.body.databaseMs).toBeGreaterThanOrEqual(0)
    expect(r.body.integrations.connected).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(r.body.integrations)).not.toContain('AIza')
  })

  test('master-key rotation re-encrypts every stored value', async () => {
    const svc = t.app.get(CredentialsService)
    const before = await svc.reveal(businessA, 'gemini')
    const oldKey = t.config.NEXORA_MASTER_KEY
    const next = Buffer.alloc(32, 9).toString('base64')
    const rotated = new Vault(keyringFromConfig(next, 2, `1:${oldKey}`))
    // Swap the vault the service uses, as a restart with the new env would.
    ;(svc as unknown as { vault: Vault }).vault = rotated
    expect(await svc.rotateAll()).toBeGreaterThan(0)
    expect(await svc.rotateAll()).toBe(0)
    expect((await t.db.credential.findMany()).every((c) => c.keyVersion === 2)).toBe(true)
    ;(svc as unknown as { vault: Vault }).vault = new Vault(keyringFromConfig(next, 2))
    expect(await svc.reveal(businessA, 'gemini')).toEqual(before)
  })
})
