import { automationDef } from '@nexora/shared'
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { OrdersService } from '../../src/commerce/orders.service'
import { ShopifyService } from '../../src/integrations/shopify/shopify.service'
import { WebhookEventsService } from '../../src/integrations/webhooks/webhook-events.service'
import { JOB_QUEUE } from '../../src/queue/job-queue'
import { FakeQueue, startApp, type TestApp } from '../support/app'
import { createTestDatabase, hasDatabase, type TestDatabase } from '../support/db'
import { FakeShopify, makeOrder, makeProduct } from '../support/fake-shopify'

/**
 * Shopify integration against MySQL and a SIMULATED Shopify store (test/support/fake-shopify.ts).
 * These prove NEXORA's own behaviour — storage, deduplication, signatures, isolation, honesty of
 * results. Live verification against a real dev store is a separate, manual step (PHASE_3_REPORT).
 */
describe.skipIf(!hasDatabase)('Shopify integration (simulated Shopify, real MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  let owner: ReturnType<TestApp['browser']>
  let businessId = ''
  const shop = new FakeShopify()

  const connect = (credentials: Record<string, string> = { clientSecret: shop.clientSecret }, settings: Record<string, string> = { storeDomain: shop.domain, clientId: shop.clientId }) =>
    owner.post('/api/v1/integrations/shopify/connect').send({ kind: 'shopify', credentials, settings })

  function webhook(topic: string, body: object, opts: { id?: string; eventId?: string; secret?: string; shopDomain?: string } = {}) {
    const raw = JSON.stringify(body)
    const hmac = createHmac('sha256', opts.secret ?? shop.clientSecret).update(raw).digest('base64')
    return t.http
      .post('/api/v1/webhooks/shopify')
      .set('content-type', 'application/json')
      .set('x-shopify-topic', topic)
      .set('x-shopify-shop-domain', opts.shopDomain ?? shop.domain)
      .set('x-shopify-webhook-id', opts.id ?? `wh-${Math.random()}`)
      .set('x-shopify-event-id', opts.eventId ?? `ev-${Math.random()}`)
      .set('x-shopify-hmac-sha256', hmac)
      .send(raw)
  }

  beforeAll(async () => {
    db = await createTestDatabase()
    t = await startApp({ DATABASE_URL: db.url })
    t.app.get(ShopifyService).fetchImpl = shop.fetch
    t.app.get(OrdersService).cancelWaitMs = 5000
    owner = t.browser()
    const r = await owner.post('/api/v1/auth/setup').send({ businessName: 'Lumen Home', ownerName: 'Sam', email: 'sam@lumen.example', password: 'owner passphrase 1', currency: 'USD', timezone: 'UTC', country: 'US' })
    expect(r.status).toBe(200)
    businessId = (await t.db.business.findFirstOrThrow()).id
    shop.addProduct(makeProduct(1, 12))
    shop.addProduct(makeProduct(2, 0))
    for (let n = 1; n <= 5; n++) shop.addOrder(makeOrder(n))
  })

  afterAll(async () => {
    await t?.close()
    await db?.drop()
  })

  test('wrong client secret: not connected, plain reason, nothing marked as working', async () => {
    const r = await connect({ clientSecret: 'shpss_wrong_secret_value_000' })
    expect(r.status).toBe(200)
    expect(r.body.status).toBe('error')
    expect(r.body.lastError).toMatch(/client ID or client secret/)
    const automations = await owner.get('/api/v1/automations')
    // Only automations that never contact customers or spend money start on (importing orders, problem alerts).
    expect(automations.body.every((a: { key: string; enabled: boolean }) => a.enabled === !!automationDef(a.key)?.startsOn)).toBe(true)
  })

  test('connect: checked with Shopify, permissions and notes reported, first import queued', async () => {
    const queue = t.app.get<FakeQueue>(JOB_QUEUE)
    const before = queue.enqueued.length
    const r = await connect()
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ status: 'connected', enabled: true, account: shop.domain, lastError: null })
    expect(r.body.checkedAt).toBeTruthy()
    expect(r.body.permissions.every((p: { granted: boolean }) => p.granted)).toBe(true)
    // PUBLIC_URL is localhost in tests: Shopify can't reach it, so NEXORA says it polls instead.
    expect(r.body.notes.map((n: { text: string }) => n.text).join(' ')).toMatch(/every 5 minutes/)
    expect(r.body.webhookUrl).toBeNull()
    expect(queue.enqueued.slice(before)).toEqual([{ job: 'ShopifySyncJob', args: [businessId, 'full'] }])
    // The issued token is stored encrypted and never returned.
    const issued = await t.db.credential.findFirstOrThrow({ where: { name: 'issued.accessToken' } })
    expect(Buffer.from(issued.ciphertext).toString('utf8')).not.toContain('shpat_fake')
    expect(JSON.stringify(r.body)).not.toMatch(/shpat_fake|shpss_test_secret/)
    expect(Object.keys(r.body.credentials).sort()).toEqual(['accessToken', 'clientSecret'])
    const store = await t.db.store.findFirstOrThrow({ where: { businessId } })
    expect(store).toMatchObject({ domain: shop.domain, name: 'Lumen Test', currency: 'USD' })
  })

  test('full sync imports orders and products; repeating it creates no duplicates', async () => {
    const svc = t.app.get(ShopifyService)
    const first = await svc.sync(businessId, { full: true })
    expect(first).toMatchObject({ orders: 5, products: 2 })
    const again = await svc.sync(businessId, { full: true })
    expect(again.orders).toBe(0)
    expect(await t.db.order.count({ where: { businessId } })).toBe(5)
    expect(await t.db.customer.count({ where: { businessId } })).toBe(5)
    const list = await owner.get('/api/v1/orders').query({ page: 1, pageSize: 25, status: 'all', search: '' })
    expect(list.status).toBe(200)
    expect(list.body.total).toBe(5)
    expect(list.body.items[0]).toMatchObject({ number: '#1005', total: 45, itemsCount: 2, paymentMethod: 'cod', confirmation: 'pending', flags: ['first_order'] })
    const detail = await owner.get(`/api/v1/orders/${list.body.items[0].id}`)
    expect(detail.body.items).toEqual([{ title: 'Terracotta planter', variant: 'Large', quantity: 2, price: 20 }])
    expect(detail.body.shippingAddress).toMatchObject({ city: 'London', country: 'United Kingdom' })
    expect(detail.body.timeline[0].text).toMatch(/received from Shopify/)
    // Product cost is captured on the order line from the variant.
    const item = await t.db.orderItem.findFirstOrThrow({ where: { order: { number: '#1001' } } })
    expect(Number(item.unitCost)).toBe(7.5)
    const products = await owner.get('/api/v1/ads/products')
    expect(products.body.map((p: { title: string; available: number }) => [p.title, p.available])).toEqual([
      ['Product 2', 0],
      ['Terracotta planter', 12]
    ])
  })

  test('incremental sync picks up only changed orders', async () => {
    shop.update(makeOrder(2).legacyResourceId, { displayFulfillmentStatus: 'FULFILLED' })
    const r = await t.app.get(ShopifyService).sync(businessId)
    expect(r.orders).toBe(1)
    const o = await t.db.order.findFirstOrThrow({ where: { number: '#1002' }, include: { events: true } })
    expect(o.fulfillment).toBe('fulfilled')
    expect(o.events.map((e) => e.text)).toContain('Fulfilled in Shopify')
  })

  test('webhooks: bad signature and unknown stores are refused; nothing is stored', async () => {
    const bad = await webhook('orders/updated', { admin_graphql_api_id: makeOrder(1).id }, { secret: 'not-the-secret' })
    expect(bad.status).toBe(401)
    const unknown = await webhook('orders/updated', { admin_graphql_api_id: makeOrder(1).id }, { shopDomain: 'someone-else.myshopify.com' })
    expect(unknown.status).toBe(401)
    expect(await t.db.webhookEvent.count()).toBe(0)
  })

  test('webhooks: stored once, queued, and a repeated delivery is acknowledged without reprocessing', async () => {
    const queue = t.app.get<FakeQueue>(JOB_QUEUE)
    const before = queue.enqueued.length
    const id = makeOrder(3).legacyResourceId
    shop.update(id, { cancelledAt: '2026-12-01T12:00:00Z' })
    const body = { id: Number(id), admin_graphql_api_id: `gid://shopify/Order/${id}`, updated_at: '2026-12-01T12:00:00Z' }
    const first = await webhook('orders/cancelled', body, { id: 'delivery-1', eventId: 'event-1' })
    const repeat = await webhook('orders/cancelled', body, { id: 'delivery-1', eventId: 'event-1' })
    // Same event through a second subscription: different delivery id, same event id.
    const viaOther = await webhook('orders/cancelled', body, { id: 'delivery-2', eventId: 'event-1' })
    expect([first.status, repeat.status, viaOther.status]).toEqual([200, 200, 200])
    const rows = await t.db.webhookEvent.findMany()
    expect(rows).toHaveLength(1)
    expect(queue.enqueued.slice(before)).toEqual([{ job: 'WebhookJob', args: [rows[0]!.id] }])
    // The 18-digit id survived exactly (JavaScript numbers would round it).
    expect((rows[0]!.payload as { body: { id: string } }).body.id).toBe(id)

    const events = t.app.get(WebhookEventsService)
    expect(await events.process(rows[0]!.id)).toEqual({ status: 'processed' })
    expect(await events.process(rows[0]!.id)).toEqual({ status: 'skipped' })
    const o = await t.db.order.findFirstOrThrow({ where: { shopifyId: id } })
    expect(o.confirmation).toBe('cancelled')
    expect(o.cancelledAt).not.toBeNull()
  })

  test('webhooks: a late, older copy never rolls an order back', async () => {
    const svc = t.app.get(ShopifyService)
    const store = await t.db.store.findFirstOrThrow({ where: { businessId } })
    const current = shop.orders.get(makeOrder(3).legacyResourceId)!
    const stale = { ...current, cancelledAt: null, updatedAt: '2026-12-01T08:00:00Z' }
    expect(await svc.upsertOrder(businessId, store.id, stale)).toBe('unchanged')
    expect((await t.db.order.findFirstOrThrow({ where: { shopifyId: current.legacyResourceId } })).cancelledAt).not.toBeNull()
  })

  test('webhooks: inventory updates change stock by Shopify inventory item id', async () => {
    const p = shop.products.get('801')!
    p.variants.nodes[0]!.inventoryQuantity = 3
    const itemId = p.variants.nodes[0]!.inventoryItem!.legacyResourceId
    // Raw JSON with the id as a bare 19-digit number, as Shopify sends it.
    const raw = `{"inventory_item_id":${itemId},"location_id":905684977,"available":3,"updated_at":"2026-12-01T13:00:00Z"}`
    const hmac = createHmac('sha256', shop.clientSecret).update(raw).digest('base64')
    const r = await t.http
      .post('/api/v1/webhooks/shopify')
      .set('content-type', 'application/json')
      .set('x-shopify-topic', 'inventory_levels/update')
      .set('x-shopify-shop-domain', shop.domain)
      .set('x-shopify-webhook-id', 'inv-1')
      .set('x-shopify-hmac-sha256', hmac)
      .send(raw)
    expect(r.status).toBe(200)
    const ev = await t.db.webhookEvent.findFirstOrThrow({ where: { topic: 'inventory_levels/update' } })
    expect(await t.app.get(WebhookEventsService).process(ev.id)).toEqual({ status: 'processed' })
    const v = await t.db.variant.findFirstOrThrow({ where: { shopifyId: '9001' } })
    expect(v.available).toBe(3)
  })

  test('orders: confirm by hand; cancel only reports success once Shopify confirms it', async () => {
    const list = await owner.get('/api/v1/orders').query({ page: 1, pageSize: 25, status: 'pending', search: '#1004' })
    const id = list.body.items[0].id
    const confirmed = await owner.post(`/api/v1/orders/${id}/confirm`).send({ id })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.confirmation).toBe('confirmed')

    shop.cancelAfterPolls = 2
    const cancelled = await owner.post(`/api/v1/orders/${id}/cancel`).send({ id, reason: 'Customer asked by phone' })
    expect(cancelled.status).toBe(200)
    expect(cancelled.body.confirmation).toBe('cancelled')
    expect(cancelled.body.timeline.map((e: { text: string }) => e.text)).toEqual(expect.arrayContaining(['Cancellation requested by you: Customer asked by phone', 'Cancelled in Shopify']))
    const sent = shop.calls.filter((c) => c.op === 'NexoraOrderCancel').at(-1)!
    expect(sent.variables).toMatchObject({ reason: 'CUSTOMER', restock: true, notifyCustomer: false })

    // Shopify refuses: the error is shown, nothing is marked cancelled again.
    const again = await owner.post(`/api/v1/orders/${id}/cancel`).send({ id, reason: '' })
    expect(again.status).toBe(409)
  }, 20_000)

  test('orders: a cancellation Shopify hasn’t finished is not reported as done', async () => {
    t.app.get(OrdersService).cancelWaitMs = 2000
    shop.cancelAfterPolls = 99
    const list = await owner.get('/api/v1/orders').query({ page: 1, pageSize: 25, status: 'all', search: '#1005' })
    const id = list.body.items[0].id
    const r = await owner.post(`/api/v1/orders/${id}/cancel`).send({ id, reason: '' })
    expect(r.status).toBe(200)
    expect(r.body.confirmation).not.toBe('cancelled')
  }, 20_000)

  test('orders: address change goes through Shopify; Shopify errors reach the right field', async () => {
    const list = await owner.get('/api/v1/orders').query({ page: 1, pageSize: 25, status: 'all', search: '#1001' })
    const id = list.body.items[0].id
    const address = { name: 'Ada Lovelace', address1: '2 New Road', address2: '', city: 'Leeds', province: 'England', zip: 'LS1 1AA', country: 'United Kingdom', phone: '+44 7700 900999' }
    const ok = await owner.put(`/api/v1/orders/${id}/address`).send({ id, address })
    expect(ok.status).toBe(200)
    expect(ok.body.shippingAddress).toMatchObject({ name: 'Ada Lovelace', address1: '2 New Road', city: 'Leeds' })
    expect(ok.body.flags).toContain('address_changed')
    const sent = shop.calls.filter((c) => c.op === 'NexoraOrderUpdate').at(-1)!
    expect((sent.variables.input as { shippingAddress: object }).shippingAddress).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace', countryCode: 'GB', provinceCode: 'ENG', phone: '+447700900999' })

    const badCountry = await owner.put(`/api/v1/orders/${id}/address`).send({ id, address: { ...address, country: 'Narnia' } })
    expect(badCountry.status).toBe(400)
    expect(badCountry.body.error.fieldErrors.country).toBeTruthy()
    const refused = await owner.put(`/api/v1/orders/${id}/address`).send({ id, address: { ...address, country: 'XX' } })
    expect(refused.status).toBe(400)
    expect(refused.body.error.fieldErrors.country).toBe('Country is not supported')
  })

  test('another business never sees these orders', async () => {
    const other = await t.db.business.create({ data: { name: 'Rival', currency: 'EUR', timezone: 'UTC', country: 'DE' } })
    const orders = await t.app.get(OrdersService).list(other.id, { page: 1, pageSize: 25, status: 'all', search: '' })
    expect(orders.total).toBe(0)
    const anyOrder = await t.db.order.findFirstOrThrow({ where: { businessId } })
    await expect(t.app.get(OrdersService).get(other.id, anyOrder.id)).rejects.toThrow(/no longer exists/)
  })

  test('protected customer data withheld: connection works, the owner is told why names are missing', async () => {
    shop.withholdCustomerData = true
    const r = await owner.post('/api/v1/integrations/shopify/test').send({ kind: 'shopify' })
    expect(r.body.ok).toBe(true)
    const list = await owner.get('/api/v1/integrations')
    const s = list.body.find((i: { kind: string }) => i.kind === 'shopify')
    expect(s.notes.map((n: { text: string }) => n.text).join(' ')).toMatch(/hiding customer names/)
    shop.withholdCustomerData = false
  })

  test('history is in plain language and holds no secrets', async () => {
    const r = await owner.get('/api/v1/integrations/shopify/activity')
    expect(r.status).toBe(200)
    expect(r.body.length).toBeGreaterThan(3)
    const all = JSON.stringify(await t.db.integrationLog.findMany())
    expect(all).not.toMatch(/shpat_|shpss_|buyer\d@example\.com/)
  })

  test('disconnect: keys and issued tokens are deleted, synced orders stay, webhooks stop being accepted', async () => {
    const r = await owner.post('/api/v1/integrations/shopify/disconnect').send({ kind: 'shopify' })
    expect(r.body.status).toBe('disconnected')
    expect(await t.db.credential.count({ where: { integration: { kind: 'shopify' } } })).toBe(0)
    expect(await t.db.order.count({ where: { businessId } })).toBe(5)
    const late = await webhook('orders/updated', { admin_graphql_api_id: makeOrder(1).id })
    expect(late.status).toBe(401)
    const audit = await t.db.auditLog.findMany({ where: { target: 'shopify' }, select: { action: true } })
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['credentials.saved', 'credentials.updated', 'integration.tested', 'integration.disconnected']))
  })
})
