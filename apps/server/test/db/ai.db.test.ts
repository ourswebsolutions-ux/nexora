import type { SupportSettings } from '@nexora/shared'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { AiService } from '../../src/ai/ai.service'
import { SupportService } from '../../src/ai/support.service'
import { hashPassword } from '../../src/auth/password'
import { AutomationEngine } from '../../src/automations/engine.service'
import { ShopifyService } from '../../src/integrations/shopify/shopify.service'
import { WebhookEventsService } from '../../src/integrations/webhooks/webhook-events.service'
import { MetaMessagingService } from '../../src/messaging/channels/meta-messaging.service'
import { InboxService } from '../../src/messaging/inbox.service'
import { MessagingService } from '../../src/messaging/messaging.service'
import { startApp, type TestApp } from '../support/app'
import { createTestDatabase, hasDatabase, type TestDatabase } from '../support/db'
import { factId, FakeAi, supportAnswer, type AiCall } from '../support/fake-ai'
import { FakeMetaMessaging, pageEvent, whatsappEvent } from '../support/fake-meta-messaging'
import { makeOrder, makeProduct } from '../support/fake-shopify'

/**
 * AI support end to end against MySQL, with SIMULATED AI providers (scripted answers), SIMULATED
 * Meta messaging and a SIMULATED linked phone: a message arrives, the automation runs, the AI is
 * asked, NEXORA checks the answer, and the reply is sent, drafted or passed to the owner.
 */
describe.skipIf(!hasDatabase)('AI providers, customer support and conversations (simulated providers, real MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  let owner: ReturnType<TestApp['browser']>
  let rival: ReturnType<TestApp['browser']>
  let businessId = ''
  let rivalId = ''
  let linked = ''
  const ai = new FakeAi()
  const meta = new FakeMetaMessaging()
  const phone: { to: string; text: string }[] = []

  const api = async (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, who = owner) => {
    const r = await who[method](`/api/v1${path}`).send(body)
    if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const settings = async (change: (s: SupportSettings) => void) => {
    const s = (await api('get', '/ai/settings')) as SupportSettings
    change(s)
    return api('put', '/ai/settings', s)
  }
  /** Runs everything that is due: the dispatcher and the steps, as the worker would. */
  async function work(): Promise<string[]> {
    const engine = t.app.get(AutomationEngine)
    const out: string[] = []
    for (let i = 0; i < 4; i++) {
      for (const e of await t.db.automationEvent.findMany({ where: { status: 'pending' } })) await engine.dispatch(e.id)
      const steps = await t.db.automationStep.findMany({ where: { status: 'pending' } })
      if (!steps.length) break
      for (const s of steps) {
        await t.db.automationStep.update({ where: { id: s.id }, data: { scheduledFor: new Date(Date.now() - 1000) } })
        out.push(await engine.runStep(s.id))
      }
    }
    return out
  }
  let n = 0
  /** A message on the linked WhatsApp phone. */
  async function writes(from: string, text: string | null, business = businessId, channel = linked): Promise<string> {
    const r = await t.app.get(InboxService).receive({ businessId: business, channelId: channel, kind: 'wa_baileys', addresses: [from], name: 'Casey', text, attachment: text === null ? 'photo' : null, providerMessageId: `in.${++n}`, at: new Date(), fromBusiness: false })
    if (r.status !== 'stored') throw new Error(r.status)
    return r.conversationId
  }
  const conversation = (id: string) => t.db.conversation.findUniqueOrThrow({ where: { id } })
  const lastStep = () => t.db.automationStep.findFirstOrThrow({ orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] })
  async function webhook(body: object): Promise<void> {
    const raw = JSON.stringify(body)
    const r = await t.http.post('/api/v1/webhooks/meta').set('content-type', 'application/json').set('x-hub-signature-256', meta.sign(raw)).send(raw)
    expect(r.status).toBe(200)
    for (const e of await t.db.webhookEvent.findMany({ where: { status: 'received' } })) await t.app.get(WebhookEventsService).process(e.id)
  }

  beforeAll(async () => {
    db = await createTestDatabase()
    t = await startApp({ DATABASE_URL: db.url })
    t.app.get(AiService).fetchImpl = ai.fetch
    t.app.get(MetaMessagingService).fetchImpl = meta.fetch
    t.app.get(SupportService).settleMs = 0
    owner = t.browser()
    await api('post', '/auth/setup', { businessName: 'Lumen Home', ownerName: 'Sam', email: 'sam@lumen.example', password: 'owner passphrase 1', currency: 'USD', timezone: 'UTC', country: 'US' })
    businessId = (await t.db.business.findFirstOrThrow()).id

    await t.db.integration.create({ data: { businessId, kind: 'shopify', status: 'connected', enabled: true, settings: {} } })
    await t.db.integration.create({ data: { businessId, kind: 'wa_baileys', status: 'connected', enabled: true, settings: {} } })
    linked = (await t.db.channel.create({ data: { businessId, kind: 'wa_baileys', label: 'Shop phone', phone: '447700900000', status: 'connected', externalId: '447700900000' } })).id
    const store = await t.db.store.create({ data: { businessId, domain: 'lumen-home.myshopify.com', name: 'Lumen Home', currency: 'USD', url: 'https://lumen.example' } })
    const shopify = t.app.get(ShopifyService)
    await shopify.upsertProduct(businessId, store.id, makeProduct(1, 12))
    await shopify.upsertOrder(businessId, store.id, makeOrder(1))
    await t.db.order.updateMany({ where: { businessId }, data: { phone: '447700900123', email: 'jane@customer.example', number: '#1001', customerName: 'Jane' } })
    t.app.get(MessagingService).register({
      kind: 'wa_baileys',
      send: async ({ to, text }) => {
        phone.push({ to, text })
        return { providerMessageId: `out.${phone.length}` }
      }
    })

    const b = await t.db.business.create({ data: { name: 'Rival Goods', currency: 'EUR', timezone: 'UTC', country: 'DE' } })
    rivalId = b.id
    await t.db.user.create({ data: { businessId: b.id, email: 'rival@rival.example', name: 'Riv', role: 'OWNER', passwordHash: await hashPassword('rival passphrase 1') } })
    rival = t.browser()
    await api('post', '/auth/login', { email: 'rival@rival.example', password: 'rival passphrase 1' }, rival)
  })
  afterAll(async () => {
    await t?.close()
    await db?.drop()
  })
  afterEach(() => ai.reset())

  /* ----------------------------------------------------------- providers ---- */

  test('connecting a provider checks the key; a wrong one is refused in plain language', async () => {
    const bad = await api('post', '/integrations/openai/connect', { kind: 'openai', credentials: { apiKey: 'sk-wrong-key-000000000000000' } })
    expect(bad).toMatchObject({ status: 'error', lastError: expect.stringContaining('didn’t accept the API key') })
    const good = await api('post', '/integrations/openai/connect', { kind: 'openai', credentials: { apiKey: ai.openaiKey } })
    expect(good.status).toBe('connected')
    expect(JSON.stringify(good)).not.toContain(ai.openaiKey)
    expect((await api('post', '/integrations/gemini/connect', { kind: 'gemini', credentials: { apiKey: ai.geminiKey } })).status).toBe('connected')
    const providers = await api('get', '/ai/providers')
    expect(providers.providers.map((p: { kind: string; model: string }) => [p.kind, p.model])).toEqual([['openai', 'gpt-6.1-terra'], ['gemini', 'gemini-4-hydrogen'], ['claude', 'claude-opus-5-5']])
    expect(JSON.stringify(providers)).not.toMatch(/sk-fake|AIza/)
  })

  test('switching provider and model needs no code: the next request goes there', async () => {
    ai.reply = (c) => supportAnswer({ topic: 'product', reply: 'It costs $20.00.', sources: [factId(c, 'Terracotta planter')] })
    await settings((s) => void (s.provider = { primary: 'openai', fallback: false }))
    const a = await api('post', '/ai/test', { message: 'How much is the terracotta planter?' })
    await settings((s) => void (s.provider = { primary: 'gemini', fallback: false }))
    await api('put', '/ai/providers/gemini/model', { kind: 'gemini', model: 'gemini-3.5-flash-lite', analysisModel: 'gemini-4-neon' })
    const b = await api('post', '/ai/test', { message: 'How much is the terracotta planter?' })
    expect([a.provider, b.provider]).toEqual(['OpenAI', 'Google Gemini'])
    expect(ai.calls.map((c) => c.model)).toEqual(['gpt-6.1-terra', 'gemini-3.5-flash-lite'])
    expect(b).toMatchObject({ escalate: false, reply: 'It costs $20.00.', sources: ['Terracotta planter'] })
  })

  test('Claude works like the others: key checked, models listed, answers used and costed', async () => {
    const bad = await api('post', '/integrations/claude/connect', { kind: 'claude', credentials: { apiKey: 'sk-ant-wrong-key-00000000000' } })
    expect(bad).toMatchObject({ status: 'error', lastError: expect.stringContaining('Anthropic Claude didn’t accept the API key') })
    const good = await api('post', '/integrations/claude/connect', { kind: 'claude', credentials: { apiKey: ai.claudeKey } })
    expect(good.status).toBe('connected')
    expect(JSON.stringify(good)).not.toContain(ai.claudeKey)
    const listed = (await api('get', '/ai/providers')).providers.find((p: { kind: string }) => p.kind === 'claude')
    expect(listed.models.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-4-8']))

    ai.reply = (c) => supportAnswer({ topic: 'product', reply: 'It costs $20.00.', sources: [factId(c, 'Terracotta planter')] })
    let before: { primary: 'openai' | 'gemini' | 'claude' | null; fallback: boolean } | undefined
    await settings((s) => void ((before = { ...s.provider }), (s.provider = { primary: 'claude', fallback: false })))
    const a = await api('post', '/ai/test', { message: 'How much is the terracotta planter?' })
    expect(a).toMatchObject({ provider: 'Anthropic Claude', escalate: false, reply: 'It costs $20.00.' })
    expect(ai.last).toMatchObject({ provider: 'claude', model: 'claude-opus-5-5', claude: { fallbacks: 'default' } })
    const priced = await t.db.aiUsage.findFirstOrThrow({ where: { provider: 'claude' }, orderBy: { createdAt: 'desc' } })
    expect([priced.model, priced.costUsd]).not.toContain(null)

    // Anthropic's own fallback answered with another model: that model is recorded, and its price isn't guessed.
    ai.claudeServedBy = 'claude-opus-4-8'
    await api('post', '/ai/test', { message: 'How much is the terracotta planter?' })
    const served = await t.db.aiUsage.findFirstOrThrow({ where: { provider: 'claude', model: 'claude-opus-4-8' } })
    expect(served).toMatchObject({ ok: true, costUsd: null })

    await settings((s) => void (s.provider = before!))
    expect((await api('post', '/integrations/claude/disconnect', { kind: 'claude' })).status).toBe('disconnected')
  })

  test('the other provider is used only when the owner allowed it', async () => {
    ai.reply = (c) => supportAnswer({ topic: 'greeting', reply: 'Hello!' , sources: [] })
    const overloaded = { provider: 'gemini' as const, status: 503, body: { error: { code: 503, status: 'UNAVAILABLE', message: 'busy' } }, times: 2 }
    ai.fail = [{ ...overloaded }]
    const off = await owner.post('/api/v1/ai/test').send({ message: 'Hi' })
    expect(off.status).toBeGreaterThanOrEqual(400)
    expect(off.body.error.message).toContain('Google Gemini isn’t responding')
    expect(ai.calls).toHaveLength(0)

    await settings((s) => void (s.provider.fallback = true))
    ai.fail = [{ ...overloaded }]
    expect((await api('post', '/ai/test', { message: 'Hi' })).provider).toBe('OpenAI')
    const log = await t.db.aiUsage.findFirstOrThrow({ where: { ok: true, fallback: true } })
    expect(log.provider).toBe('openai')
    await settings((s) => void (s.provider = { primary: 'openai', fallback: false }))
  })

  test('an empty account shows as a warning; the owner’s daily limit and budget stop requests before they are made', async () => {
    ai.fail = [{ provider: 'openai', status: 429, body: { error: { code: 'insufficient_quota', message: 'quota' } }, times: 2 }]
    const r = await owner.post('/api/v1/ai/test').send({ message: 'Hi' })
    expect(r.body.error.message).toContain('no credit left')
    expect((await api('get', '/integrations')).find((i: { kind: string }) => i.kind === 'openai').lastError).toContain('no credit left')

    await settings((s) => void (s.limits.requestsPerDay = 1))
    expect((await owner.post('/api/v1/ai/test').send({ message: 'Hi' })).body.error.message).toContain('limit of 1 requests a day')
    await settings((s) => void ((s.limits.requestsPerDay = 1000), (s.limits.monthlyBudgetUsd = 0.1)))
    await t.db.aiUsage.create({ data: { businessId, provider: 'openai', model: 'x', purpose: 'report', inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: '0.20', ok: true, latencyMs: 1, fallback: false } })
    expect((await owner.post('/api/v1/ai/test').send({ message: 'Hi' })).body.error.message).toContain('monthly budget')
    expect(ai.calls).toHaveLength(0)
    await settings((s) => void (s.limits.monthlyBudgetUsd = null))
  })

  test('usage: tokens, estimated cost, purpose and errors of every request; nothing of another business', async () => {
    ai.tokens = { input: 2000, output: 100, cached: 1000 }
    ai.reply = () => supportAnswer({ topic: 'greeting', reply: 'Hello!' })
    const today = new Date().toISOString().slice(0, 10)
    const before = await api('get', `/ai/usage?range=${encodeURIComponent(JSON.stringify({ from: today, to: today }))}`)
    await api('post', '/ai/test', { message: 'Hi' })
    const after = await api('get', `/ai/usage?range=${encodeURIComponent(JSON.stringify({ from: today, to: today }))}`)
    expect(after.totals.requests).toBe(before.totals.requests + 1)
    expect(after.totals.inputTokens).toBe(before.totals.inputTokens + 2000)
    expect(after.recent[0]).toMatchObject({ provider: 'openai', model: 'gpt-6.1-terra', purpose: 'support_test', ok: true, inputTokens: 2000, outputTokens: 100, costUsd: 0.00155 })
    expect(after.totals.failed).toBeGreaterThanOrEqual(3)
    expect(after.recent.some((r: { error: string | null }) => r.error?.includes('no credit left'))).toBe(true)
    expect((await api('get', `/ai/usage?range=${encodeURIComponent(JSON.stringify({ from: today, to: today }))}`, undefined, rival)).totals.requests).toBe(0)
  })

  /* ----------------------------------------------------------- knowledge ---- */

  test('notes on handling support guide the AI but are never a fact it can quote as its source', async () => {
    const note = await api('post', '/ai/knowledge', { kind: 'support', title: 'Planter questions', content: 'Our supplier margin is thin; suggest the matching saucer.' })
    ai.reply = (c) => supportAnswer({ topic: 'product', reply: 'It costs $20.00.', sources: [factId(c, 'Terracotta planter')] })
    const r = await api('post', '/ai/test', { message: 'How much is the terracotta planter?' })
    expect(ai.last.system).toContain('suggest the matching saucer')
    expect(ai.last.prompt).not.toContain('supplier margin')
    expect(r.sources).toEqual(['Terracotta planter'])
    await api('delete', `/ai/knowledge/${note.id}`)
  })

  test('knowledge: only matching entries of this business are sent; switched-off ones aren’t; changes apply at once', async () => {
    const k = await api('post', '/ai/knowledge', { kind: 'policy', title: 'Returns', content: 'You can return unused items within 30 days. Return shipping is free.', enabled: true })
    await api('post', '/ai/knowledge', { kind: 'faq', title: 'Old returns text', content: 'Returns within 14 days only.', enabled: false })
    await api('post', '/ai/knowledge', { kind: 'policy', title: 'Returns', content: 'RIVAL-SECRET returns within 99 days.', enabled: true }, rival)
    ai.reply = (c) => supportAnswer({ topic: 'returns', reply: 'You can return unused items within 30 days.', sources: [factId(c, 'Returns')] })
    const r = await api('post', '/ai/test', { message: 'Can I return something?' })
    expect(r).toMatchObject({ sources: ['Returns'], escalate: false })
    expect(ai.last.prompt).toContain('within 30 days')
    expect(ai.last.prompt).not.toMatch(/14 days|RIVAL-SECRET/)

    await api('put', `/ai/knowledge/${k.id}`, { id: k.id, kind: 'policy', title: 'Returns', content: 'You can return unused items within 45 days.', enabled: true })
    // The old figure is no longer in the facts, so the same answer is now refused twice and not sent.
    const stale = await api('post', '/ai/test', { message: 'Can I return something?' })
    expect(stale).toMatchObject({ escalate: true, reason: expect.stringContaining('wasn’t backed') })
    expect(ai.last.prompt).toMatch(/rejected: These figures are not in the facts: 30/)
    expect((await rival.put(`/api/v1/ai/knowledge/${k.id}`).send({ id: k.id, kind: 'policy', title: 'x1', content: 'taken over', enabled: true })).status).toBe(404)
  })

  test('a document becomes knowledge; other file types are refused', async () => {
    const ok = await owner.post('/api/v1/ai/knowledge/document').attach('file', Buffer.from('Gift wrapping\n\nGift wrapping costs $4.00 per item.'), 'gift wrapping.txt')
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ kind: 'document', source: 'document', fileName: 'gift wrapping.txt' })
    expect((await owner.post('/api/v1/ai/knowledge/document').attach('file', Buffer.from('MZ\x00\x01'), 'setup.exe')).status).toBe(400)
    ai.reply = (c) => supportAnswer({ topic: 'other', reply: 'Gift wrapping costs $4.00 per item.', sources: [factId(c, 'gift wrapping')] })
    expect((await api('post', '/ai/test', { message: 'Do you offer gift wrapping?' })).escalate).toBe(false)
  })

  /* ------------------------------------------------------------- replies ---- */

  test('AI off in Automations: a customer message is stored and nobody is answered', async () => {
    const id = await writes('447700900777', 'Hello?')
    await work()
    expect(phone).toHaveLength(0)
    expect(ai.calls).toHaveLength(0)
    expect(await conversation(id)).toMatchObject({ unread: 1 })
  })

  test('approval mode: the AI writes a draft, the owner sends it, and it goes out once', async () => {
    await api('put', '/automations/messaging.whatsapp_ai/enabled', { key: 'messaging.whatsapp_ai', enabled: true })
    ai.reply = (c) => supportAnswer({ topic: 'product', reply: 'Yes, it is in stock at $20.00.', sources: [factId(c, 'Terracotta planter')] })
    const id = await writes('447700900111', 'Is the terracotta planter available?')
    await work()
    expect(phone).toHaveLength(0)
    const c = (await api('get', '/inbox/conversations')).find((x: { id: string }) => x.id === id)
    expect(c.draft).toMatchObject({ text: 'Yes, it is in stock at $20.00.', sources: ['Terracotta planter'] })
    const send = { id, text: c.draft.text, requestId: 'req-aaaaaaaa-0001' }
    await api('post', `/inbox/conversations/${id}/messages`, send)
    await api('post', `/inbox/conversations/${id}/messages`, send)
    expect(phone).toEqual([{ to: '447700900111', text: 'Yes, it is in stock at $20.00.' }])
    expect((await conversation(id)).draft).toBeNull()
  })

  test('automatic mode: one answer per message, with conversation context on the next one', async () => {
    await settings((s) => void (s.defaultMode = 'auto'))
    phone.length = 0
    ai.reply = (c) => supportAnswer({ topic: 'product', reply: 'It is in stock and costs $20.00.', sources: [factId(c, 'Terracotta planter')] })
    const id = await writes('447700900222', 'Do you have the terracotta planter?')
    await work()
    expect(phone).toHaveLength(1)
    expect(ai.last.system).toContain('automated assistant')
    // The same delivery again, and the same event again: no second answer.
    const again = await t.app.get(InboxService).receive({ businessId, channelId: linked, kind: 'wa_baileys', addresses: ['447700900222'], name: 'Casey', text: 'Do you have the terracotta planter?', attachment: null, providerMessageId: `in.${n}`, at: new Date(), fromBusiness: false })
    expect(again.status).toBe('duplicate')
    const event = await t.db.automationEvent.findFirstOrThrow({ where: { type: 'message.received' }, orderBy: { createdAt: 'desc' } })
    await t.db.automationEvent.update({ where: { id: event.id }, data: { status: 'pending' } })
    await work()
    expect(phone).toHaveLength(1)

    await writes('447700900222', 'And how much was it again?')
    await work()
    expect(ai.last.prompt).toMatch(/Customer: Do you have the terracotta planter\?\nYou: It is in stock and costs \$20\.00\.\nCustomer: And how much was it again\?/)
    expect(phone).toHaveLength(2)
    const messages = await api('get', `/inbox/conversations/${id}/messages`)
    expect(messages.map((m: { author: string }) => m.author)).toEqual(['customer', 'ai', 'customer', 'ai'])
    // The inbox list shows an AI reply as the AI's, never as the owner's.
    const listed = (await api('get', '/inbox/conversations')).find((x: { id: string }) => x.id === id)
    expect(listed.lastMessage).toMatchObject({ direction: 'out', author: 'ai' })
  })

  test('an invented price is never sent: one retry, then the conversation goes to the owner', async () => {
    phone.length = 0
    ai.reply = (c) => supportAnswer({ topic: 'product', reply: 'Today only $9.99!', sources: [factId(c, 'Terracotta planter')] })
    const id = await writes('447700900333', 'Price of the terracotta planter?')
    await work()
    expect(ai.calls).toHaveLength(2)
    expect(phone.map((m) => m.text).join()).not.toContain('9.99')
    expect(phone).toHaveLength(1) // only the owner's "a person will answer" text
    expect(await conversation(id)).toMatchObject({ needsHuman: true, handoverReason: expect.stringContaining('wasn’t backed') })
  })

  test('refund requests, complaints and the owner’s words go to a person; the AI then stays silent', async () => {
    phone.length = 0
    const id = await writes('447700900444', 'I want my money back, refund me')
    await work()
    expect(ai.calls).toHaveLength(0) // the word "refund" needs no AI
    expect(await conversation(id)).toMatchObject({ needsHuman: true, handoverReason: 'They mentioned “refund”.' })
    expect(phone).toHaveLength(1)
    await writes('447700900444', 'Hello? Anyone?')
    await work()
    expect(ai.calls).toHaveLength(0)
    expect(phone).toHaveLength(1)

    ai.reply = () => supportAnswer({ topic: 'complaint', reply: 'Sorry!' })
    const other = await writes('447700900445', 'This arrived broken, very unhappy')
    await work()
    expect(await conversation(other)).toMatchObject({ needsHuman: true, handoverReason: 'The customer has a complaint.' })
  })

  test('taking over stops the AI at once, also while it is writing; giving it back lets it answer again', async () => {
    phone.length = 0
    const id = await writes('447700900555', 'Do you ship abroad?')
    // The owner takes over while the AI is still thinking.
    const take = () => t.db.conversation.update({ where: { id }, data: { mode: 'human', modeSetBy: 'owner' } })
    const original = ai.fetch
    t.app.get(AiService).fetchImpl = async (u, i) => {
      await take()
      return original(u, i)
    }
    ai.reply = () => supportAnswer({ topic: 'greeting', reply: 'Hi!' })
    await work()
    t.app.get(AiService).fetchImpl = ai.fetch
    expect(phone).toHaveLength(0)
    expect((await lastStep()).summary).toContain('handling this conversation yourself')

    await api('put', `/inbox/conversations/${id}/mode`, { id, mode: 'auto' })
    await writes('447700900555', 'Hello?')
    await work()
    expect(phone).toEqual([{ to: '447700900555', text: 'Hi!' }])
    // Writing yourself is taking over too.
    await api('post', `/inbox/conversations/${id}/messages`, { id, text: 'Sam here, how can I help?', requestId: 'req-aaaaaaaa-0002' })
    expect((await conversation(id)).mode).toBe('human')
  })

  test('order status: a known WhatsApp number sees its own order; another one has to prove it, and never learns whose it is', async () => {
    phone.length = 0
    ai.reply = (c) => supportAnswer({ topic: 'order', reply: 'Your order #1001 is not shipped yet.', sources: [factId(c, 'Order #1001')] })
    await writes('447700900123', 'Where is my order?')
    await work()
    expect(phone.at(-1)).toEqual({ to: '447700900123', text: 'Your order #1001 is not shipped yet.' })
    expect(ai.last.prompt).not.toMatch(/jane@customer|900123/)

    const asked: AiCall[] = []
    ai.reply = (c) => {
      asked.push(c)
      return supportAnswer({ action: 'clarify', topic: 'order', reply: 'Please send the e-mail address used for order 1001.' })
    }
    await writes('447700900666', 'What is the status of order 1001?')
    await work()
    expect(asked[0]!.prompt).not.toMatch(/Order #1001, placed/)
    expect(asked[0]!.prompt).toContain('haven’t proved which order is theirs')
    await writes('447700900666', 'wrong@mail.example')
    await work()
    expect(ai.last.prompt).not.toMatch(/Order #1001, placed/)
    await writes('447700900666', 'sorry, jane@customer.example')
    await work()
    expect(ai.last.prompt).toMatch(/Order #1001, placed/)
    expect(ai.last.prompt).not.toContain('jane@customer.example')
  })

  test('a photo can’t be read by the AI, so a person is called; the reply limit per customer holds', async () => {
    const id = await writes('447700900888', null)
    await work()
    expect((await conversation(id)).handoverReason).toContain('photo')
    await settings((s) => void (s.limits.perConversation = 1))
    ai.reply = () => supportAnswer({ topic: 'greeting', reply: 'Hi!' })
    const b = await writes('447700900889', 'Hi')
    await work()
    await writes('447700900889', 'Hi again')
    await work()
    expect(await conversation(b)).toMatchObject({ needsHuman: true, handoverReason: expect.stringContaining('your limit') })
    await settings((s) => void (s.limits.perConversation = 20))
  })

  test('provider down while a customer waits: tried again later, then a person is called. Nothing is invented', async () => {
    phone.length = 0
    ai.fail = [{ provider: 'openai', status: 503, body: {}, times: 50 }]
    const id = await writes('447700900990', 'Hi there')
    await work()
    expect((await conversation(id)).needsHuman).toBe(true)
    expect((await conversation(id)).handoverReason).toContain('isn’t responding')
    expect(phone.map((m) => m.text)).toEqual(['Thanks for your message. A member of our team will get back to you shortly.'])
  })

  /* ------------------------------------------------------------- channels ---- */

  test('WhatsApp Cloud, Messenger and Instagram arrive through one signed address, each with its own AI behaviour', async () => {
    for (const [kind, credentials, s] of [
      ['wa_cloud', { accessToken: 'EAA-fake-wa-token-000000', appSecret: meta.appSecret }, { phoneNumberId: '70001', businessAccountId: '60001' }],
      ['messenger', { pageAccessToken: 'EAA-fake-page-token-000', appSecret: meta.appSecret }, { pageId: '80001' }],
      ['instagram', { accessToken: 'EAA-fake-ig-token-00000', appSecret: meta.appSecret }, { instagramAccountId: '90001' }]
    ] as const) {
      const r = await api('post', `/integrations/${kind}/connect`, { kind, credentials, settings: s })
      expect(r.lastError, kind).toBeNull()
      expect(r.status, kind).toBe('connected')
      expect(JSON.stringify(r)).not.toContain(meta.appSecret)
    }
    for (const key of ['messaging.messenger_ai', 'messaging.instagram_ai']) await api('put', `/automations/${key}/enabled`, { key, enabled: true })
    await settings((x) => {
      x.channels.messenger = { mode: 'suggest', instructions: 'Mention our Facebook group.' }
      x.channels.instagram = { mode: 'off', instructions: '' }
    })
    ai.reply = () => supportAnswer({ topic: 'greeting', reply: 'Hello from the AI' })

    const raw = JSON.stringify(pageEvent('111', 'Hi'))
    expect((await t.http.post('/api/v1/webhooks/meta').set('content-type', 'application/json').set('x-hub-signature-256', 'sha256=00').send(raw)).status).toBe(401)

    await webhook(whatsappEvent('15550107777', 'Hi on Cloud'))
    await webhook(pageEvent('111', 'Hi on Messenger'))
    await webhook(pageEvent('222', 'Hi on Instagram', 'instagram'))
    await work()
    expect(meta.sent).toEqual([{ path: '70001/messages', to: '15550107777', text: 'Hello from the AI' }])
    const by = async (kind: 'messenger' | 'instagram') => t.db.conversation.findFirstOrThrow({ where: { businessId, channel: { kind } }, include: { contact: true } })
    expect((await by('messenger')).draft).toMatchObject({ text: 'Hello from the AI' })
    expect(ai.calls.find((c) => c.system.includes('Facebook group'))).toBeTruthy()
    expect(ai.calls).toHaveLength(2) // Instagram: the AI wasn't asked at all
    expect(await by('instagram')).toMatchObject({ mode: 'human', draft: null })
  })

  test('outside the 24-hour window nothing is sent on Meta channels, and the owner is told why', async () => {
    const c = await t.db.conversation.findFirstOrThrow({ where: { businessId, channel: { kind: 'messenger' } } })
    await t.db.conversation.update({ where: { id: c.id }, data: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } })
    await t.db.message.updateMany({ where: { conversationId: c.id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } })
    const before = meta.sent.length
    const r = await owner.post(`/api/v1/inbox/conversations/${c.id}/messages`).send({ id: c.id, text: 'Late answer', requestId: 'req-aaaaaaaa-0003' })
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/24 hours/)
    expect(meta.sent).toHaveLength(before)
  })

  /* ------------------------------------------------------------ isolation ---- */

  test('another business sees none of this: conversations, messages, knowledge, drafts', async () => {
    const c = await t.db.conversation.findFirstOrThrow({ where: { businessId } })
    expect(await api('get', '/inbox/conversations', undefined, rival)).toEqual([])
    for (const r of [
      await rival.get(`/api/v1/inbox/conversations/${c.id}/messages`),
      await rival.post(`/api/v1/inbox/conversations/${c.id}/messages`).send({ id: c.id, text: 'hi', requestId: 'req-aaaaaaaa-0004' }),
      await rival.put(`/api/v1/inbox/conversations/${c.id}/mode`).send({ id: c.id, mode: 'auto' }),
      await rival.post(`/api/v1/inbox/conversations/${c.id}/suggest`).send({ id: c.id })
    ]) expect(r.status).toBe(404)
    expect((await api('get', '/ai/knowledge', undefined, rival)).map((k: { content: string }) => k.content)).toEqual(['RIVAL-SECRET returns within 99 days.'])
    expect(await t.db.aiUsage.count({ where: { businessId: rivalId } })).toBe(0)
  })

  test('the inbox still lists a conversation whose last message an automation sent', async () => {
    const id = await writes('447700900777', 'Hello')
    const sent = await t.app.get(MessagingService).reply({ businessId, conversationId: id, text: 'Your order is confirmed.', idempotencyKey: 'auto:last-message' })
    expect(sent.status).toBe('sent')
    const list = await api('get', '/inbox/conversations')
    const row = (list.items ?? list).find((c: { id: string }) => c.id === id)
    expect(row.lastMessage).toMatchObject({ text: 'Your order is confirmed.', direction: 'out', author: 'automation' })
  })
})
