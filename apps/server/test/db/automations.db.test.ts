import type { ChannelKind } from '@nexora/db'
import { WORKFLOW_TEMPLATES } from '@nexora/shared'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { hashPassword } from '../../src/auth/password'
import { AutomationEventsService } from '../../src/automations/automation-events.service'
import { AutomationEngine, WORKFLOW_HOURLY_LIMIT } from '../../src/automations/engine.service'
import { zonedTime, localParts } from '../../src/automations/time'
import { ProviderError } from '../../src/integrations/provider-http'
import { ShopifyService } from '../../src/integrations/shopify/shopify.service'
import { MessagingService, NotSent, type MessageProvider } from '../../src/messaging/messaging.service'
import { NotificationsService } from '../../src/notifications/notifications.service'
import { JOB_QUEUE } from '../../src/queue/job-queue'
import { SettingsService } from '../../src/settings/settings.service'
import { FakeQueue, startApp, type TestApp } from '../support/app'
import { createTestDatabase, hasDatabase, type TestDatabase } from '../support/db'
import { makeOrder, makeProduct } from '../support/fake-shopify'

/** A SIMULATED WhatsApp connection: records what would be sent; can be told to fail. */
class FakeWhatsApp implements MessageProvider {
  readonly sent: { to: string; text: string; buttons?: string[] }[] = []
  failNext: Error[] = []
  constructor(readonly kind: ChannelKind) {}
  async send(i: { to: string; text: string; buttons?: string[] }): Promise<{ providerMessageId: string }> {
    const e = this.failNext.shift()
    if (e) throw e
    this.sent.push({ to: i.to, text: i.text, buttons: i.buttons })
    return { providerMessageId: `wamid.${this.sent.length}.${Date.now()}` }
  }
}

const TZ = 'Europe/Berlin'
const phoneOf = (n: number) => `+44 7700 9${String(n).padStart(5, '0')}`

/**
 * The automation engine against MySQL, with SIMULATED Shopify orders (built in the test) and a
 * SIMULATED WhatsApp provider. Integrations are marked connected directly in the database here;
 * live verification with real WhatsApp numbers belongs to the WhatsApp step.
 */
describe.skipIf(!hasDatabase)('automation engine (simulated providers, real MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  let owner: ReturnType<TestApp['browser']>
  let rival: ReturnType<TestApp['browser']>
  let businessId = ''
  let storeId = ''
  const wa = new FakeWhatsApp('wa_baileys')
  const engine = () => t.app.get(AutomationEngine)
  const queue = () => t.app.get<FakeQueue>(JOB_QUEUE)
  const shopify = () => t.app.get(ShopifyService)
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

  /** A new Shopify order placed a minute ago, with its own customer phone. */
  async function newOrder(n: number, o: Parameters<typeof makeOrder>[1] = {}): Promise<string> {
    const base = makeOrder(n)
    const phone = phoneOf(n)
    const node = makeOrder(n, {
      createdAt: ago(60_000),
      updatedAt: ago(30_000),
      customer: { ...base.customer!, defaultPhoneNumber: { phoneNumber: phone } },
      shippingAddress: { ...base.shippingAddress!, phone },
      ...o
    })
    await shopify().upsertOrder(businessId, storeId, node)
    return (await t.db.order.findFirstOrThrow({ where: { shopifyId: node.legacyResourceId } })).id
  }
  const paid = { paymentGatewayNames: ['shopify_payments'], displayFinancialStatus: 'PAID' }

  async function dispatchAll(): Promise<number> {
    let runs = 0
    for (const e of await t.db.automationEvent.findMany({ where: { status: 'pending' }, orderBy: { createdAt: 'asc' } })) runs += (await engine().dispatch(e.id)).runs
    return runs
  }
  /** Makes every pending step of a run due now and runs them in order. */
  async function runSteps(where: { runId: string }): Promise<string[]> {
    const steps = await t.db.automationStep.findMany({ where: { status: 'pending', runId: where.runId }, orderBy: { index: 'asc' } })
    const out: string[] = []
    for (const s of steps) {
      await t.db.automationStep.update({ where: { id: s.id }, data: { scheduledFor: new Date(Date.now() - 1000) } })
      out.push(await engine().runStep(s.id))
    }
    return out
  }
  const runsFor = async (orderId: string) => {
    const events = await t.db.automationEvent.findMany({ where: { subjectId: orderId }, select: { id: true } })
    return t.db.automationRun.findMany({ where: { eventId: { in: events.map((e) => e.id) } }, include: { steps: { orderBy: { index: 'asc' } } }, orderBy: { createdAt: 'asc' } })
  }
  /** Runs the next pending step of a run, made due now. */
  async function next(runId: string): Promise<string> {
    const s = await t.db.automationStep.findFirstOrThrow({ where: { runId, status: 'pending' }, orderBy: { index: 'asc' } })
    await t.db.automationStep.update({ where: { id: s.id }, data: { scheduledFor: new Date(Date.now() - 1000) } })
    return engine().runStep(s.id)
  }
  const enable = (key: string, enabled = true) => owner.put(`/api/v1/automations/${key}/enabled`).send({ key, enabled })

  beforeAll(async () => {
    db = await createTestDatabase()
    t = await startApp({ DATABASE_URL: db.url })
    owner = t.browser()
    const r = await owner.post('/api/v1/auth/setup').send({ businessName: 'Lumen Home', ownerName: 'Sam', email: 'sam@lumen.example', password: 'owner passphrase 1', currency: 'USD', timezone: TZ, country: 'DE' })
    expect(r.status).toBe(200)
    businessId = (await t.db.business.findFirstOrThrow()).id
    // Simulated connections: marked connected directly (their own checks are tested in Phase 3).
    for (const kind of ['shopify', 'wa_baileys', 'meta_ads']) {
      await t.db.integration.create({ data: { businessId, kind, status: 'connected', enabled: true, settings: kind === 'meta_ads' ? { adAccountId: 'act_111222333' } : {} } })
    }
    await t.db.channel.create({ data: { businessId, kind: 'wa_baileys', label: 'Shop phone', phone: '447700900000', status: 'connected', externalId: '447700900000' } })
    storeId = (await t.db.store.create({ data: { businessId, domain: 'lumen-home.myshopify.com', name: 'Lumen Home', currency: 'USD' } })).id
    t.app.get(MessagingService).register(wa)
    await shopify().upsertProduct(businessId, storeId, makeProduct(1, 12))

    const b = await t.db.business.create({ data: { name: 'Rival Goods', currency: 'EUR', timezone: 'UTC', country: 'DE' } })
    await t.db.user.create({ data: { businessId: b.id, email: 'rival@rival.example', name: 'Riv', role: 'OWNER', passwordHash: await hashPassword('rival passphrase 1') } })
    rival = t.browser()
    expect((await rival.post('/api/v1/auth/login').send({ email: 'rival@rival.example', password: 'rival passphrase 1' })).status).toBe(200)
  })

  afterAll(async () => {
    await t?.close()
    await db?.drop()
  })

  test('importing old orders raises no events (no bulk messages); a new order raises one event, once', async () => {
    await shopify().upsertOrder(businessId, storeId, makeOrder(1)) // placed 8 days ago
    expect(await t.db.automationEvent.count()).toBe(0)
    const id = await newOrder(2)
    await shopify().upsertOrder(businessId, storeId, makeOrder(2, { createdAt: ago(60_000), updatedAt: ago(10_000) }))
    const events = await t.db.automationEvent.findMany({ where: { subjectId: id } })
    expect(events.map((e) => e.type)).toEqual(['order.created'])
    // The new order was handed to the queue straight away.
    expect(queue().enqueued.some((j) => j.job === 'AutomationDispatchJob' && j.args[0] === events[0]!.id)).toBe(true)
  })

  test('automations that are off never run; order import is on by default, customer messages are off', async () => {
    const list = await owner.get('/api/v1/automations')
    const state = (k: string) => list.body.find((a: { key: string }) => a.key === k)
    expect(state('orders.sync').enabled).toBe(true)
    expect(state('orders.confirmation').enabled).toBe(false)
    expect(await dispatchAll()).toBe(0)
    expect(await t.db.automationRun.count()).toBe(0)
    expect(wa.sent).toHaveLength(0)
  })

  test('order confirmation: waits, then sends one WhatsApp message (simulated); the order awaits the reply', async () => {
    expect((await enable('orders.confirmation')).status).toBe(200)
    const id = await newOrder(3, paid)
    expect(await dispatchAll()).toBe(1)
    const [run] = await runsFor(id)
    expect(run).toMatchObject({ key: 'orders.confirmation', status: 'pending' })
    const step = run!.steps[0]!
    expect(step.scheduledFor.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000) // the 5-minute wait
    expect(await engine().runStep(step.id)).toBe('not due yet')

    const history = await owner.get('/api/v1/automations/runs').query({ status: 'scheduled', page: 1, pageSize: 20 })
    expect(history.body.items[0]).toMatchObject({ status: 'scheduled', canStop: true, title: 'Ask customers to confirm new orders' })

    expect(await next(run!.id)).toBe('succeeded')
    expect(wa.sent).toHaveLength(1)
    expect(wa.sent[0]).toMatchObject({ to: '447700900003', buttons: ['Confirm', 'Change address', 'Cancel'] })
    expect(wa.sent[0]!.text).toMatch(/order #1003 \(\$45\.00\) at Lumen Home/)
    expect((await t.db.order.findUniqueOrThrow({ where: { id } })).confirmation).toBe('awaiting_reply')
    expect(await t.db.message.count({ where: { status: 'sent', direction: 'out' } })).toBe(1)

    // Running the same step or the same event again does nothing.
    expect(await engine().runStep(step.id)).toBe('not pending')
    const ev = await t.db.automationEvent.findFirstOrThrow({ where: { subjectId: id } })
    expect((await engine().dispatch(ev.id)).status).toBe('already handled')
    await t.db.automationEvent.update({ where: { id: ev.id }, data: { status: 'pending' } })
    expect((await engine().dispatch(ev.id)).runs).toBe(0)
    expect(wa.sent).toHaveLength(1)
    const done = await owner.get('/api/v1/automations/runs').query({ status: 'all', page: 1, pageSize: 20 })
    expect(done.body.items[0]).toMatchObject({ status: 'succeeded', canRetry: false })
  })

  test('cash on delivery: the COD check takes over, so the customer gets one message, not two', async () => {
    expect((await enable('orders.cod_verification')).status).toBe(200)
    const id = await newOrder(4)
    await dispatchAll()
    const runs = await runsFor(id)
    expect(runs.map((r) => r.key)).toEqual(['orders.cod_verification'])
    expect(await next(runs[0]!.id)).toBe('succeeded')
    expect(wa.sent.at(-1)!.text).toMatch(/cash on delivery/)
    expect(wa.sent.filter((m) => m.to === '447700900004')).toHaveLength(1)
  })

  test('reminders: sent while the customer hasn’t answered, and stop as soon as they do', async () => {
    await owner.put('/api/v1/automations/orders.reminders/config').send({ key: 'orders.reminders', config: { afterHours: 1, maxReminders: 2 } })
    expect((await enable('orders.reminders')).status).toBe(200)
    const id = await newOrder(5, paid)
    await dispatchAll()
    const runs = await runsFor(id)
    expect(runs.map((r) => r.key).sort()).toEqual(['orders.confirmation', 'orders.reminders'])
    const reminders = runs.find((r) => r.key === 'orders.reminders')!
    expect(reminders.steps.map((s) => s.action)).toEqual(['confirm_order', 'confirm_order', 'mark_no_response'])
    // Before the confirmation goes out there is nothing to remind about.
    await next(runs.find((r) => r.key === 'orders.confirmation')!.id)
    expect(await next(reminders.id)).toBe('succeeded')
    expect(wa.sent.at(-1)!.text).toMatch(/reminder/)
    await t.db.order.update({ where: { id }, data: { confirmation: 'confirmed' } })
    expect(await next(reminders.id)).toBe('skipped')
    const after = await t.db.automationRun.findUniqueOrThrow({ where: { id: reminders.id }, include: { steps: { orderBy: { index: 'asc' } } } })
    expect(after.steps.map((s) => s.status)).toEqual(['succeeded', 'skipped', 'cancelled'])
    expect(after.status).toBe('succeeded')
    expect(wa.sent.filter((m) => m.to === '447700900005')).toHaveLength(2)
    await enable('orders.reminders', false)
  })

  test('pause holds planned steps and resume continues them; switching off cancels them for good', async () => {
    const id = await newOrder(6, paid)
    await dispatchAll()
    const [run] = await runsFor(id)
    const paused = await owner.put('/api/v1/automations/orders.confirmation/paused').send({ key: 'orders.confirmation', paused: true })
    expect(paused.body).toMatchObject({ enabled: true, paused: true, scheduled: 1 })
    expect(await next(run!.id)).toBe('paused')
    const before = queue().enqueued.length
    await engine().queueDue()
    expect(queue().enqueued.slice(before).some((j) => j.args[0] === run!.steps[0]!.id)).toBe(false)
    // While paused, new orders don't start it (paused automations don't catch up later).
    const other = await newOrder(7, paid)
    await dispatchAll()
    expect(await runsFor(other)).toHaveLength(0)

    expect((await owner.put('/api/v1/automations/orders.confirmation/paused').send({ key: 'orders.confirmation', paused: false })).body.paused).toBe(false)
    expect(queue().enqueued.some((j) => j.job === 'AutomationStepJob' && j.args[0] === run!.steps[0]!.id)).toBe(true)
    expect(await engine().runStep(run!.steps[0]!.id)).toBe('succeeded')

    const id8 = await newOrder(8, paid)
    await dispatchAll()
    const [run8] = await runsFor(id8)
    expect((await enable('orders.confirmation', false)).body.scheduled).toBe(0)
    const off = await t.db.automationRun.findUniqueOrThrow({ where: { id: run8!.id }, include: { steps: true } })
    expect(off.status).toBe('cancelled')
    expect(off.steps[0]!.summary).toMatch(/Switched off/)
    expect(await engine().runStep(off.steps[0]!.id)).toBe('not pending')
    expect(wa.sent.some((m) => m.to === '447700900008')).toBe(false)
    expect(await t.db.auditLog.count({ where: { action: { in: ['automation.paused', 'automation.resumed', 'automation.disabled'] } } })).toBeGreaterThanOrEqual(3)
    await enable('orders.confirmation')
  })

  test('retries only when the message certainly wasn’t sent; an uncertain send is never repeated', async () => {
    // 1. Not sent (socket not ready): tried again later, sent once.
    wa.failNext = [new NotSent('WhatsApp isn’t ready yet.', true)]
    const a = await newOrder(9, paid)
    await dispatchAll()
    const [runA] = await runsFor(a)
    expect(await next(runA!.id)).toBe('retry later')
    const stepA = await t.db.automationStep.findFirstOrThrow({ where: { runId: runA!.id } })
    expect(stepA).toMatchObject({ status: 'pending', attempts: 1 })
    expect(stepA.scheduledFor.getTime()).toBeGreaterThan(Date.now())
    expect(await next(runA!.id)).toBe('succeeded')
    expect(wa.sent.filter((m) => m.to === '447700900009')).toHaveLength(1)

    // 2. Timed out: may have been sent, so never repeated, and the owner can't retry it either.
    wa.failNext = [new ProviderError('network', 'WhatsApp didn’t answer in time.')]
    const b = await newOrder(10, paid)
    await dispatchAll()
    const [runB] = await runsFor(b)
    expect(await next(runB!.id)).toBe('failed')
    expect(await t.db.automationStep.findFirstOrThrow({ where: { runId: runB!.id } })).toMatchObject({ status: 'failed', inDoubt: true })
    expect(await t.db.message.findFirstOrThrow({ where: { idempotencyKey: `confirm:${b}` } })).toMatchObject({ status: 'queued' })
    const failed = await owner.get('/api/v1/automations/runs').query({ status: 'failed', page: 1, pageSize: 20 })
    expect(failed.body.items.find((r: { id: string }) => r.id === runB!.id)).toMatchObject({ canRetry: false })
    const retryB = await owner.post(`/api/v1/automations/runs/${runB!.id}/retry`).send({ id: runB!.id })
    expect(retryB.status).toBe(409)
    expect(retryB.body.error.message).toMatch(/can’t tell whether this already happened/)

    // 3. Refused (not on WhatsApp): not sent, the owner is told, and can try again by hand.
    wa.failNext = [new NotSent('This number isn’t on WhatsApp.', false)]
    const c = await newOrder(11, paid)
    await dispatchAll()
    const [runC] = await runsFor(c)
    expect(await next(runC!.id)).toBe('failed')
    // Both problems were reported, each honestly: one uncertain, one certainly not delivered.
    expect((await t.db.notification.findMany({ where: { event: 'confirmation_failed' }, orderBy: { createdAt: 'asc' } })).map((n) => n.title)).toEqual(['Confirmation may not have arrived', 'Confirmation not delivered'])
    const retryC = await owner.post(`/api/v1/automations/runs/${runC!.id}/retry`).send({ id: runC!.id })
    expect(retryC.status).toBe(200)
    expect(retryC.body.status).toBe('running')
    expect(await next(runC!.id)).toBe('succeeded')
    expect(wa.sent.filter((m) => m.to === '447700900011')).toHaveLength(1)
  })

  test('WhatsApp connection choice: the automation’s own choice, the default, and the fallback', async () => {
    const m = t.app.get(MessagingService)
    const settings = t.app.get(SettingsService)
    const send = (n: number, provider?: 'default' | 'wa_baileys' | 'wa_cloud') => m.sendToCustomer({ businessId, phone: phoneOf(100 + n), name: 'Pat', text: 'Hello', idempotencyKey: `route:${n}`, provider })
    expect(await send(1, 'wa_cloud')).toEqual({ status: 'skipped', reason: 'WhatsApp Business Platform isn’t connected yet, so nothing was sent.' })
    await settings.set(businessId, 'whatsapp.routing', { defaultProvider: 'wa_cloud', fallbackEnabled: false })
    expect((await send(2)).status).toBe('skipped')
    await settings.set(businessId, 'whatsapp.routing', { defaultProvider: 'wa_cloud', fallbackEnabled: true })
    expect(await send(3)).toMatchObject({ status: 'sent', via: 'wa_baileys' })
    expect(await send(4, 'wa_baileys')).toMatchObject({ status: 'sent', via: 'wa_baileys' })
    await settings.set(businessId, 'whatsapp.routing', { defaultProvider: null, fallbackEnabled: false })
    // The same message key is never sent twice.
    expect(await send(4, 'wa_baileys')).toEqual({ status: 'skipped', reason: 'This message was already sent.' })
  })

  test('one customer gets at most 5 automatic messages a day, from all automations together', async () => {
    const m = t.app.get(MessagingService)
    const results = []
    for (let i = 0; i < 6; i++) results.push(await m.sendToCustomer({ businessId, phone: phoneOf(200), name: 'Kim', text: `Message ${i}`, idempotencyKey: `cap:${i}` }))
    expect(results.slice(0, 5).every((r) => r.status === 'sent')).toBe(true)
    expect(results[5]).toEqual({ status: 'skipped', reason: 'This customer already got 5 automatic messages in the last 24 hours.' })
  })

  test('owner notifications: chosen per event, never twice, WhatsApp only outside quiet hours', async () => {
    const settings = t.app.get(SettingsService)
    const s = await settings.get(businessId, 'notifications.owner')
    await settings.set(businessId, 'notifications.owner', { ...s, whatsappEnabled: true, recipientPhone: '+44 7700 900999', events: { ...s.events, payment_received: true }, quietHours: { enabled: false, from: '22:00', to: '08:00' } })
    const id = await newOrder(12, paid)
    await dispatchAll()
    const runs = await runsFor(id)
    const alert = runs.find((r) => r.key === 'orders.sync')!
    expect(alert.summary).toMatch(/Payment received/)
    await runSteps({ runId: alert.id })
    const n = await t.db.notification.findFirstOrThrow({ where: { event: 'payment_received' } })
    expect(n.body).toBe('Order #1012 ($45.00) is paid.')
    expect(wa.sent.at(-1)).toMatchObject({ to: '447700900999' })
    expect(await t.db.notification.count({ where: { event: 'new_order' } })).toBe(0) // switched off by default

    const notifications = t.app.get(NotificationsService)
    const alertOnce = () => notifications.notify({ businessId, event: 'spend_alert', title: 'Test', body: 'Once', dedupeKey: 'once:1' })
    expect((await alertOnce()).shown).toBe(true)
    expect(await alertOnce()).toMatchObject({ shown: false, reason: 'duplicate' })
    await settings.set(businessId, 'notifications.owner', { ...(await settings.get(businessId, 'notifications.owner')), quietHours: { enabled: true, from: '00:00', to: '23:59' } })
    const sent = wa.sent.length
    expect(await notifications.notify({ businessId, event: 'spend_alert', title: 'Quiet', body: 'Night' })).toMatchObject({ shown: true, whatsapp: 'quiet' })
    expect(wa.sent.length).toBe(sent)
    await settings.set(businessId, 'notifications.owner', { ...(await settings.get(businessId, 'notifications.owner')), quietHours: { enabled: false, from: '22:00', to: '08:00' } })
    const test = await owner.post('/api/v1/notifications/test').send({})
    expect(test.body).toEqual({ ok: true, message: 'A test alert was sent to your WhatsApp and shown in NEXORA.' })
  })

  test('older saved notification settings gain new events with their defaults', async () => {
    const settings = t.app.get(SettingsService)
    const s = await settings.get(businessId, 'notifications.owner')
    const { workflow_alert: _, integration_problem: __, ...older } = s.events
    await t.db.businessSetting.update({ where: { businessId_key: { businessId, key: 'notifications.owner' } }, data: { value: { ...s, events: older } } })
    const read = await settings.get(businessId, 'notifications.owner')
    expect(read.events.workflow_alert).toBe(true)
    expect(read.recipientPhone).toBe('+44 7700 900999') // the rest kept, not reset to defaults
  })

  test('workflows: built from a template, tested on real data without sending, run only when conditions hold', async () => {
    const tpl = WORKFLOW_TEMPLATES.find((w) => w.key === 'big_order_alert')!
    const draft = { name: tpl.name, templateKey: tpl.key, trigger: tpl.trigger, conditions: [{ field: 'order.total', op: 'gte', value: 40 }], steps: tpl.steps, schedule: tpl.schedule }
    const created = await owner.post('/api/v1/workflows').send(draft)
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({ enabled: false, needs: [], runs7d: 0 })

    const notes = await t.db.notification.count()
    const tried = await owner.post('/api/v1/workflows/test').send(draft)
    expect(tried.body).toMatchObject({ wouldRun: true, sample: expect.stringMatching(/^Order #10/) })
    expect(tried.body.steps.at(-1).text).toMatch(/^Notify you .*: “Tell me about big orders” — Big order #10\d\d from Buyer \d+: \$45\.00\./)
    expect(await t.db.notification.count()).toBe(notes) // nothing sent

    const id = created.body.id
    expect((await owner.put(`/api/v1/workflows/${id}/enabled`).send({ id, enabled: true })).body.enabled).toBe(true)
    const big = await newOrder(13, paid)
    const small = await newOrder(14, { ...paid, totalPriceSet: { shopMoney: { amount: '20.00', currencyCode: 'USD' } } })
    await dispatchAll()
    const wf = (await runsFor(big)).find((r) => r.workflowId === id)!
    expect(wf).toBeTruthy()
    expect((await runsFor(small)).some((r) => r.workflowId === id)).toBe(false)
    await runSteps({ runId: wf.id })
    const n = await t.db.notification.findFirstOrThrow({ where: { event: 'workflow_alert', title: tpl.name } })
    expect(n.body).toBe('Big order #1013 from Buyer 13: $45.00.')

    const bad = await owner.post('/api/v1/workflows').send({ ...draft, steps: [{ ...tpl.steps[0], message: 'Track: {{tracking_url}}' }] })
    expect(bad.status).toBe(400)
    expect(bad.body.error.fieldErrors['steps.0']).toMatch(/isn’t available for this trigger/)

    const list = await owner.get('/api/v1/workflows')
    expect(list.body[0]).toMatchObject({ id, runs7d: 1, lastStatus: 'ok' })
  })

  test('daily schedules run once, at the business’s local time; weekly ones only on their day', async () => {
    const tpl = WORKFLOW_TEMPLATES.find((w) => w.key === 'morning_pending')!
    const daily = (await owner.post('/api/v1/workflows').send({ ...tpl, schedule: { at: '09:00', weekday: 1, businessHoursOnly: false } })).body
    await owner.put(`/api/v1/workflows/${daily.id}/enabled`).send({ id: daily.id, enabled: true })
    const today = localParts(TZ).date
    const weekday = localParts(TZ, zonedTime(TZ, today, '12:00')).weekday
    const weeklyDraft = (on: number) => ({ ...tpl, name: `Weekly check ${on}`, trigger: 'schedule.weekly', steps: [{ ...tpl.steps[0], message: '{{orders_last_week}} orders last week.' }], schedule: { at: '09:00', weekday: on, businessHoursOnly: false } })
    const weekly = (await owner.post('/api/v1/workflows').send(weeklyDraft((weekday + 1) % 7))).body
    expect(weekly.id).toBeTruthy()
    await owner.put(`/api/v1/workflows/${weekly.id}/enabled`).send({ id: weekly.id, enabled: true })

    const at = (hhmm: string) => zonedTime(TZ, today, hhmm)
    const changed = (hhmm: string) => t.db.workflow.updateMany({ where: { id: { in: [daily.id, weekly.id] } }, data: { updatedAt: at(hhmm) } })
    // Switched on at 09:02 for 09:00: waits for tomorrow instead of firing immediately.
    await changed('09:02')
    await engine().tick(at('09:05'))
    expect(await t.db.automationEvent.count({ where: { type: { in: ['schedule.daily', 'schedule.weekly'] } } })).toBe(0)
    await changed('07:00')
    const scheduled = () => t.db.automationEvent.findMany({ where: { type: { in: ['schedule.daily', 'schedule.weekly'] } } })
    await engine().tick(at('08:30'))
    expect(await scheduled()).toHaveLength(0)
    await engine().tick(at('09:05'))
    expect((await scheduled()).map((e) => e.dedupeKey)).toEqual([`schedule:workflow:${daily.id}:${today}`])
    await engine().tick(at('09:30'))
    await engine().tick(at('11:00'))
    expect(await scheduled()).toHaveLength(1)
    await dispatchAll()
    const run = await t.db.automationRun.findFirstOrThrow({ where: { workflowId: daily.id } })
    await runSteps({ runId: run.id })
    const n = await t.db.notification.findFirstOrThrow({ where: { title: tpl.name } })
    expect(n.body).toMatch(/^\d+ orders are waiting for confirmation\. Yesterday: 0 orders, \$0\.00 in sales\.$/)
    // Today is the right day for this one.
    const onDay = (await owner.post('/api/v1/workflows').send(weeklyDraft(weekday))).body
    await owner.put(`/api/v1/workflows/${onDay.id}/enabled`).send({ id: onDay.id, enabled: true })
    await t.db.workflow.update({ where: { id: onDay.id }, data: { updatedAt: at('07:00') } })
    await engine().tick(at('09:05'))
    expect((await scheduled()).map((e) => e.dedupeKey)).toContain(`schedule:workflow:${onDay.id}:${today}`)
    await t.db.automationEvent.updateMany({ where: { subjectId: `workflow:${onDay.id}` }, data: { status: 'dispatched' } })
    for (const id of [daily.id, weekly.id, onDay.id]) await owner.delete(`/api/v1/workflows/${id}`).send({ id })
  })

  test('after a restart: due steps are queued again, interrupted sends are not repeated, stranded events are dispatched', async () => {
    const id = await newOrder(15, paid)
    await dispatchAll()
    const [run] = await runsFor(id)
    const step = run!.steps[0]!
    await t.db.automationStep.update({ where: { id: step.id }, data: { scheduledFor: new Date(Date.now() - 1000) } })
    const before = queue().enqueued.length
    await engine().tick()
    expect(queue().enqueued.slice(before).some((j) => j.job === 'AutomationStepJob' && j.args[0] === step.id)).toBe(true)

    // The worker stopped in the middle of sending: NEXORA can't know, so it doesn't send again.
    await t.db.automationStep.update({ where: { id: step.id }, data: { status: 'running', startedAt: new Date(Date.now() - 20 * 60_000) } })
    await engine().tick()
    expect(await t.db.automationStep.findUniqueOrThrow({ where: { id: step.id } })).toMatchObject({ status: 'failed', inDoubt: true })
    expect((await t.db.automationRun.findUniqueOrThrow({ where: { id: run!.id } })).status).toBe('failed')

    await t.app.get(AutomationEventsService).emit(businessId, [{ type: 'order.created', subjectId: id, dedupeKey: 'stranded:1' }])
    const stranded = await t.db.automationEvent.findFirstOrThrow({ where: { dedupeKey: 'stranded:1' } })
    await t.db.automationEvent.update({ where: { id: stranded.id }, data: { createdAt: new Date(Date.now() - 60_000) } })
    const mark = queue().enqueued.length
    await engine().tick()
    expect(queue().enqueued.slice(mark).some((j) => j.job === 'AutomationDispatchJob' && j.args[0] === stranded.id)).toBe(true)
    await t.db.automationEvent.update({ where: { id: stranded.id }, data: { status: 'dispatched' } })
  })

  test('low stock: a Shopify stock drop alerts the owner at their threshold', async () => {
    expect((await enable('business.inventory_alerts')).status).toBe(200)
    await shopify().upsertProduct(businessId, storeId, makeProduct(1, 3))
    await dispatchAll()
    const run = await t.db.automationRun.findFirstOrThrow({ where: { key: 'business.inventory_alerts' } })
    await runSteps({ runId: run.id })
    const n = await t.db.notification.findFirstOrThrow({ where: { event: 'low_inventory' } })
    expect(n.body).toBe('Only 3 left of Terracotta planter (Large).')
  })

  test('ad results: a pause is suggested and waits for the owner; nothing changes at Meta by itself', async () => {
    const acc = await t.db.metaAdAccount.create({ data: { businessId, externalId: '111222333', name: 'Lumen Ads', currency: 'USD', timezone: TZ } })
    const camp = await t.db.campaign.create({
      data: { businessId, adAccountId: acc.id, externalId: '120001', name: 'Spring sale', objective: 'OUTCOME_SALES', status: 'active', metaStatus: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: '20.00', startTime: new Date(Date.now() - 10 * 86_400_000) }
    })
    const today = localParts(TZ).date
    for (let d = 0; d < 5; d++) {
      const date = new Date(`${today}T00:00:00Z`)
      date.setUTCDate(date.getUTCDate() - d)
      await t.db.insightDaily.create({ data: { businessId, level: 'campaign', entityId: '120001', date, spend: '15.00', impressions: 1000, clicks: 20, purchases: 0, purchaseValue: '0.00' } })
    }
    expect((await enable('ads.recommendations')).status).toBe(200)
    expect((await enable('ads.auto_pause')).status).toBe(200)
    await t.app.get(AutomationEventsService).emit(businessId, [{ type: 'campaign.results', subjectId: camp.id, dedupeKey: `campaign.results:${camp.id}:test` }])
    await dispatchAll()
    for (const r of await t.db.automationRun.findMany({ where: { key: { in: ['ads.recommendations', 'ads.auto_pause'] } } })) await runSteps({ runId: r.id })

    const recs = await owner.get('/api/v1/ads/recommendations')
    expect(recs.body).toHaveLength(1) // both automations agree; the second doesn't repeat it
    expect(recs.body[0]).toMatchObject({ kind: 'pause', campaignName: 'Spring sale', status: 'pending', reason: expect.stringMatching(/without a sale/) })
    expect(await t.db.notification.count({ where: { event: 'poor_campaign' } })).toBe(1)
    const rejected = await owner.post(`/api/v1/ads/recommendations/${recs.body[0].id}/decision`).send({ id: recs.body[0].id, decision: 'reject' })
    expect(rejected.body.status).toBe('rejected')
    expect((await t.db.campaign.findUniqueOrThrow({ where: { id: camp.id } })).status).toBe('active')
    expect(await t.db.adAction.count()).toBe(0)

    // The same campaign on the same day is judged once per automation.
    await t.app.get(AutomationEventsService).emit(businessId, [{ type: 'campaign.results', subjectId: camp.id, dedupeKey: `campaign.results:${camp.id}:test2` }])
    expect(await dispatchAll()).toBe(0)
  })

  test('a workflow that starts too often is paused and the owner is told', async () => {
    const tpl = WORKFLOW_TEMPLATES.find((w) => w.key === 'big_order_alert')!
    const wf = (await owner.post('/api/v1/workflows').send({ ...tpl, name: 'Noisy', conditions: [] })).body
    await owner.put(`/api/v1/workflows/${wf.id}/enabled`).send({ id: wf.id, enabled: true })
    await t.db.automationRun.createMany({ data: Array.from({ length: WORKFLOW_HOURLY_LIMIT }, (_, i) => ({ businessId, key: `workflow:${wf.id}`, idempotencyKey: `noise:${i}`, workflowId: wf.id, status: 'succeeded' as const })) })
    await newOrder(16, paid)
    await dispatchAll()
    const after = (await owner.get('/api/v1/workflows')).body.find((w: { id: string }) => w.id === wf.id)
    expect(after.paused).toBe(true)
    expect(await t.db.notification.count({ where: { title: 'A workflow was paused' } })).toBe(1)
  })

  test('a notification that failed to save can be told again, and is then told only once', async () => {
    const svc = t.app.get(NotificationsService)
    const alert = { businessId, event: 'automation_error' as const, title: 'Atomic check', body: 'x', dedupeKey: 'atomic:1', force: true }
    await expect(svc.notify({ ...alert, href: 'x'.repeat(300) })).rejects.toThrow() // too long to store
    expect(await svc.notify(alert)).toMatchObject({ shown: true })
    expect(await svc.notify(alert)).toMatchObject({ shown: false, reason: 'duplicate' })
    expect(await t.db.notification.count({ where: { title: 'Atomic check' } })).toBe(1)
  })

  test('each business sees and controls only its own automations', async () => {
    const mine = await owner.get('/api/v1/workflows')
    expect(mine.body.length).toBeGreaterThan(0)
    expect((await rival.get('/api/v1/workflows')).body).toEqual([])
    const id = mine.body[0].id
    expect((await rival.put(`/api/v1/workflows/${id}/enabled`).send({ id, enabled: false })).status).toBe(404)
    expect((await rival.get('/api/v1/automations/runs').query({ status: 'all', page: 1, pageSize: 20 })).body.total).toBe(0)
    const run = await t.db.automationRun.findFirstOrThrow({ where: { businessId } })
    expect((await rival.post(`/api/v1/automations/runs/${run.id}/stop`).send({ id: run.id })).status).toBe(404)
    expect((await rival.get('/api/v1/ads/recommendations')).body).toEqual([])
    expect(await t.db.automationRun.count({ where: { NOT: { businessId } } })).toBe(0)
  })

  test('the overview reports real counts', async () => {
    const r = await owner.get('/api/v1/automations/overview')
    expect(r.status).toBe(200)
    const pending = await t.db.automationStep.count({ where: { businessId, status: 'pending' } })
    expect(r.body).toMatchObject({ scheduled: pending, workerOnline: false, queue: { waiting: 0, running: 0, failed: 0 } })
    expect(r.body.automations.on).toBeGreaterThanOrEqual(5)
    expect(r.body.last24h.failed).toBeGreaterThanOrEqual(2)
    expect(r.body.recentFailures.length).toBeGreaterThan(0)
    expect(r.body.workflows.total).toBeGreaterThan(0)
  })
})
