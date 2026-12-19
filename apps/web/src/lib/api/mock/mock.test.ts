import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATIONS, WORKFLOW_TEMPLATES, WorkflowInput, contract, missingRequirements, type EndpointId, type InputOf, type OutputOf } from '@nexora/shared'
import { ApiError } from '../types'
import { mockTransport, resetMockDb } from './index'

/* The mock answers after a short simulated delay; advance fake timers instead of waiting. */
async function call<K extends EndpointId>(id: K, input: InputOf<K>): Promise<OutputOf<K>> {
  const p = mockTransport.call(id, input)
  p.catch(() => undefined)
  await vi.advanceTimersByTimeAsync(2000)
  return p
}
async function fails(id: EndpointId, input: unknown): Promise<ApiError> {
  try {
    await call(id, input as never)
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError)
    return e as ApiError
  }
  throw new Error(`${id} was expected to fail`)
}

const range = { from: '2026-01-01', to: '2026-01-31' }
const SECRET = 'shpat_THIS-MUST-NEVER-COME-BACK-9f2c'
const CLIENT_SECRET = 'client-secret-ALSO-PRIVATE-77ab'

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  localStorage.clear()
  resetMockDb() // keeps the owner account, like "Reset sample data" in the app
  const owner = { email: 'owner@example.com', password: 'a-long-password' }
  if ((await call('auth.status', {})).setupRequired) await call('auth.setup', { ...owner, businessName: 'Test shop', ownerName: 'Owner', currency: 'USD', timezone: 'UTC', country: 'US' })
  else await call('auth.login', owner)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('sample data follows the API contract', () => {
  it('answers every read endpoint with output the contract accepts', async () => {
    const errors = vi.spyOn(console, 'error')
    const order = (await call('orders.list', { page: 1, pageSize: 5, status: 'all', search: '' })).items[0]!
    const convo = (await call('inbox.list', { channel: 'all', view: 'open', search: '' }))[0]!
    const report = await call('reports.generate', { kind: 'monthly', range })
    const { thread } = await call('assistant.ask', { threadId: null, question: 'How many orders did I get today?' })
    const inputs: Partial<Record<EndpointId, unknown>> = {
      'ads.insights': { range },
      'ai.usage': { range },
      'analytics.productCosts': { show: 'all' },
      'reports.get': { id: report.id },
      'assistant.messages': { id: thread.id },
      'dashboard.summary': { range },
      'dashboard.activity': { limit: 10 },
      'orders.list': { page: 1, pageSize: 25 },
      'orders.get': { id: order.id },
      'inbox.messages': { id: convo.id },
      'ads.overview': { range },
      'ads.campaigns': { range },
      'analytics.report': { range, granularity: 'week' },
      'automations.runs': { page: 1, pageSize: 25 },
      'integrations.activity': { kind: 'shopify' },
      'integrations.choices': { kind: 'meta_ads' }
    }
    const reads = (Object.keys(contract) as EndpointId[]).filter((id) => contract[id].method === 'GET' && id !== 'whatsapp.pairing')
    expect(reads.length).toBeGreaterThan(25)
    for (const id of reads) {
      const out = await call(id, (inputs[id] ?? {}) as never)
      expect(contract[id].output.safeParse(out).success, id).toBe(true)
    }
    expect(errors).not.toHaveBeenCalled()
  })

  it('rejects input the contract rejects, with field errors', async () => {
    const e = await fails('business.update', { name: '' })
    expect(e.status).toBe(400)
    expect(Object.keys(e.fieldErrors).length).toBeGreaterThan(0)
  })

  it('requires a signed-in owner outside sign-in and setup', async () => {
    await call('auth.logout', {})
    expect((await fails('orders.counts', {})).status).toBe(401)
    expect((await call('auth.status', {})).authenticated).toBe(false)
  })
})

describe('credentials', () => {
  it('never returns a secret, only a masked hint', async () => {
    await call('integrations.disconnect', { kind: 'shopify' })
    await call('integrations.connect', { kind: 'shopify', credentials: { accessToken: SECRET, clientSecret: CLIENT_SECRET }, settings: { storeDomain: 'test-shop.myshopify.com' } })
    const list = await call('integrations.list', {})
    const json = JSON.stringify(list)
    expect(json).not.toContain(SECRET)
    expect(json).not.toContain('THIS-MUST-NEVER')
    expect(json).not.toContain('ALSO-PRIVATE')
    const shopify = list.find((i) => i.kind === 'shopify')!
    expect(shopify.status).toBe('connected')
    expect(shopify.credentials.accessToken).toMatchObject({ configured: true, hint: '…9f2c' })
  })

  it('keeps the existing secret when a replacement is left empty', async () => {
    const before = (await call('integrations.list', {})).find((i) => i.kind === 'shopify')!
    await call('integrations.connect', { kind: 'shopify', credentials: {}, settings: { storeDomain: 'other-shop.myshopify.com' } })
    const after = (await call('integrations.list', {})).find((i) => i.kind === 'shopify')!
    expect(after.credentials.accessToken).toEqual(before.credentials.accessToken)
    expect(after.settings.storeDomain).toBe('other-shop.myshopify.com')
  })

  it('checks the Shopify store address', async () => {
    await call('integrations.disconnect', { kind: 'shopify' })
    const e = await fails('integrations.connect', { kind: 'shopify', credentials: { accessToken: SECRET, clientSecret: CLIENT_SECRET }, settings: { storeDomain: 'example.com' } })
    expect(e.fieldErrors.storeDomain).toMatch(/myshopify/)
  })

  it('forgets the secret on disconnect', async () => {
    const i = await call('integrations.disconnect', { kind: 'openai' })
    expect(Object.values(i.credentials).every((c) => !c.configured && c.hint === null)).toBe(true)
  })
})

describe('switches only work when they can', () => {
  it('refuses to switch on an automation whose connection is missing', async () => {
    const connected = new Set((await call('integrations.list', {})).filter((i) => i.status === 'connected' && i.enabled).map((i) => i.kind))
    const blocked = AUTOMATIONS.find((a) => missingRequirements(a, connected).length > 0)
    expect(blocked, 'seed should leave at least one automation unavailable').toBeDefined()
    const e = await fails('automations.setEnabled', { key: blocked!.key, enabled: true })
    expect(e.status).toBe(409)
    expect(e.message).toMatch(/^Connect /)
  })

  it('moves automations back to the default WhatsApp connection when theirs is disconnected', async () => {
    const wa = AUTOMATIONS.find((a) => a.config.some((f) => f.type === 'whatsapp_provider'))!
    await call('automations.updateConfig', { key: wa.key, config: { provider: 'wa_baileys' } })
    await call('integrations.disconnect', { kind: 'wa_baileys' })
    const st = (await call('automations.list', {})).find((a) => a.key === wa.key)!
    expect(st.config.provider).toBe('default')
    expect((await call('whatsapp.routing', {})).defaultProvider).toBeNull()
  })

  it('refuses a WhatsApp connection that is not connected', async () => {
    const wa = AUTOMATIONS.find((a) => a.config.some((f) => f.type === 'whatsapp_provider'))!
    const e = await fails('automations.updateConfig', { key: wa.key, config: { provider: 'wa_cloud' } })
    expect(e.status).toBe(400)
  })

  it('does not cancel an order that has shipped', async () => {
    const shipped = (await call('orders.list', { page: 1, pageSize: 100, status: 'all', search: '' })).items.find((o) => o.fulfillment !== 'unfulfilled')!
    expect((await fails('orders.cancel', { id: shipped.id, reason: '' })).status).toBe(409)
  })

  it('blocks a budget increase above the spending limit', async () => {
    const rec = (await call('ads.recommendations', {})).find((r) => r.kind === 'increase_budget' && r.status === 'pending')
    expect(rec).toBeDefined()
    const guard = await call('ads.guard', {})
    await call('ads.updateGuard', { ...guard, maxBudgetIncreasePct: 0 })
    const e = await fails('ads.decide', { id: rec!.id, decision: 'approve' })
    expect(e.status).toBe(409)
    const after = (await call('ads.recommendations', {})).find((r) => r.id === rec!.id)!
    expect(after.status).toBe('blocked')
    expect(after.blockedReason).toBeTruthy()
  })

  it('saves a workflow switched off and refuses to switch it on without its connection', async () => {
    const template = WORKFLOW_TEMPLATES.find((t) => t.key === 'keyword_price')!
    const w = await call('workflows.create', WorkflowInput.parse(template))
    expect(w.enabled).toBe(false)
    const bad = await fails('workflows.create', { ...WorkflowInput.parse(template), steps: [{ action: 'flag_order' }] })
    expect(bad.fieldErrors['steps.0']).toBeTruthy()
    for (const kind of ['wa_baileys', 'messenger'] as const) await call('integrations.disconnect', { kind })
    expect((await fails('workflows.setEnabled', { id: w.id, enabled: true })).message).toMatch(/^Connect /)
    expect((await fails('workflows.setPaused', { id: w.id, paused: true })).status).toBe(409)
  })
})

describe('profit in sample data', () => {
  it('is not calculated while a cost is missing, and is once the owner adds it', async () => {
    const to = new Date().toISOString().slice(0, 10)
    const from = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10)
    const query = { range: { from, to }, granularity: 'week' as const }
    const before = await call('analytics.report', query)
    expect(before.totals.netProfit).toBeNull()
    expect(before.completeness.missing.map((m) => m.key)).toContain('product_cost')
    for (const p of await call('analytics.productCosts', { show: 'missing' })) await call('analytics.setProductCost', { variantId: p.variantId, cost: 10 })
    const t = (await call('analytics.report', query)).totals
    expect(t.grossProfit).toBeCloseTo(t.netRevenue - t.productCost, 1)
    expect(t.netProfit).toBeCloseTo(t.grossProfit! - t.shippingCost! - t.codFees - t.paymentFees - t.otherCosts - t.adSpend! - t.expenses, 1)
  })
})
