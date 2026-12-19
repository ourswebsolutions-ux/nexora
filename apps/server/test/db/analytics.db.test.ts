import type { AnalyticsReport, AssistantAnswer, Insights, Report } from '@nexora/shared'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { AiService } from '../../src/ai/ai.service'
import { hashPassword } from '../../src/auth/password'
import { AutomationEventsService } from '../../src/automations/automation-events.service'
import { AutomationEngine } from '../../src/automations/engine.service'
import { addDays } from '../../src/automations/time'
import { MetaAdsService } from '../../src/integrations/meta/meta-ads.service'
import { startApp, type TestApp } from '../support/app'
import { createTestDatabase, hasDatabase, type TestDatabase } from '../support/db'
import { FakeAi, step } from '../support/fake-ai'

/**
 * Figures from real rows in MySQL: what is calculated, what is refused, and what the owner's
 * assistant may say about it. The AI is SIMULATED (scripted); Meta is SIMULATED where it is asked
 * for reach.
 */
describe.skipIf(!hasDatabase)('analytics, reports, insights and the owner assistant (simulated AI, real MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  let owner: ReturnType<TestApp['browser']>
  let rival: ReturnType<TestApp['browser']>
  let businessId = ''
  let storeId = ''
  const product: Record<string, { id: string; variant: string }> = {}
  const ai = new FakeAi()
  const today = new Date().toISOString().slice(0, 10)
  const day = (n: number) => addDays(today, -n)
  const last7 = { from: day(7), to: day(1) }

  const api = async (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, who = owner) => {
    const r = await (method === 'get' && body ? who.get(`/api/v1${path}`).query(Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]))) : who[method](`/api/v1${path}`).send(body))
    if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const report = (range = last7, granularity = 'day'): Promise<AnalyticsReport> => api('get', '/analytics/report', { range, granularity })

  let n = 0
  async function order(daysAgo: number, o: { items?: [string, number, number, (number | null)?][]; total?: number; tax?: number; refunded?: number; cod?: boolean; paid?: boolean; cancelled?: boolean; returned?: boolean; currency?: string; confirmation?: string; business?: string; store?: string } = {}) {
    n++
    const items = o.items ?? [['Lamp', 1, 100, 40]]
    const total = o.total ?? items.reduce((s, i) => s + i[1] * i[2], 0)
    return t.db.order.create({
      data: {
        businessId: o.business ?? businessId, storeId: o.store ?? storeId, shopifyId: String(1_000_000 + n), number: `#${2000 + n}`, customerName: `Customer ${n}`, phone: `4477009${String(n).padStart(5, '0')}`,
        currency: o.currency ?? 'USD', subtotal: total, total, shipping: 0, tax: o.tax ?? 0, refunded: o.refunded ?? 0, shippingAddress: {}, paymentMethod: o.cod ? 'cod' : 'paid', financialStatus: o.paid === false ? 'PENDING' : 'PAID',
        confirmation: (o.confirmation ?? 'confirmed') as never, fulfillment: o.returned ? 'returned' : 'delivered', placedAt: new Date(`${day(daysAgo)}T12:00:00Z`), cancelledAt: o.cancelled ? new Date() : null,
        items: { create: items.map(([title, quantity, unitPrice, cost]) => ({ title, quantity, currentQuantity: quantity, unitPrice, unitCost: cost === undefined ? 40 : cost, variantId: o.business ? null : (product[title]?.variant ?? null) })) }
      } as never
    })
  }
  async function newProduct(title: string, available: number, unitCost: number | null) {
    n++
    const p = await t.db.product.create({ data: { businessId, storeId, shopifyId: `p${n}`, title, handle: title.toLowerCase(), status: 'active', variants: { create: { shopifyId: `v${n}`, title: 'Default Title', price: 100, available, unitCost } } } as never, include: { variants: true } })
    product[title] = { id: p.id, variant: (p as unknown as { variants: { id: string }[] }).variants[0]!.id }
  }

  beforeAll(async () => {
    db = await createTestDatabase()
    t = await startApp({ DATABASE_URL: db.url })
    t.app.get(AiService).fetchImpl = ai.fetch
    owner = t.browser()
    await api('post', '/auth/setup', { businessName: 'Lumen Home', ownerName: 'Sam', email: 'sam@lumen.example', password: 'owner passphrase 1', currency: 'USD', timezone: 'UTC', country: 'US' })
    businessId = (await t.db.business.findFirstOrThrow()).id
    const b = await t.db.business.create({ data: { name: 'Rival Goods', currency: 'USD', timezone: 'UTC', country: 'DE' } })
    await t.db.user.create({ data: { businessId: b.id, email: 'rival@rival.example', name: 'Riv', role: 'OWNER', passwordHash: await hashPassword('rival passphrase 1') } })
    rival = t.browser()
    await api('post', '/auth/login', { email: 'rival@rival.example', password: 'rival passphrase 1' }, rival)
    const rivalStore = await t.db.store.create({ data: { businessId: b.id, domain: 'rival.myshopify.com', name: 'Rival', currency: 'USD' } })

    // Before any store is connected there is nothing to calculate, and the screens say so.
    const empty = await report()
    expect(empty.totals).toMatchObject({ orders: 0, netProfit: null, grossProfit: null, averageOrderValue: null, adSpend: null })
    expect(empty.completeness.missing[0]!.key).toBe('store')

    storeId = (await t.db.store.create({ data: { businessId, domain: 'lumen-home.myshopify.com', name: 'Lumen Home', currency: 'USD' } })).id
    await t.db.integration.create({ data: { businessId, kind: 'shopify', status: 'connected', enabled: true, settings: {} } })
    await newProduct('Lamp', 3, 40)
    await newProduct('Vase', 50, null)
    // This period: 5 live orders. The one before: 2.
    await order(1)
    await order(2)
    await order(3, { items: [['Lamp', 2, 100, 40]], total: 220, tax: 20 })
    await order(3, { total: 100, refunded: 50 })
    await order(4, { cod: true, paid: false, returned: true, refunded: 100 })
    await order(4, { cancelled: true })
    await order(5, { currency: 'EUR' })
    await order(9)
    await order(10)
    for (let i = 0; i < 3; i++) await order(2, { items: [['Rival-only item', 1, 999, 1]], business: b.id, store: rivalStore.id })
  })
  afterAll(async () => {
    await t?.close()
    await db?.drop()
  })
  afterEach(() => ai.reset())

  /* -------------------------------------------------------- calculations ---- */

  test('sales, refunds, returns, tax and cancelled orders; shipping cost missing means no net profit', async () => {
    const r = await report()
    expect(r.totals).toMatchObject({ orders: 5, cancelled: 1, returned: 1, sales: 620, refunds: 150, tax: 20, netRevenue: 450, productCost: 200, grossProfit: 250, shippingCost: null, netProfit: null, netProfitAtMost: 250, averageOrderValue: 124 })
    expect(r.completeness).toMatchObject({ status: 'incomplete', missing: [{ key: 'shipping_cost' }] })
    expect(r.completeness.notes.join(' ')).toContain('1 order in another currency')
    expect(r.previous).toMatchObject({ orders: 2, sales: 200 })
    expect(r.series).toHaveLength(7)
    expect(r.series.every((s) => s.netProfit === null || s.orders === 0)).toBe(true)
    expect(r.conversion.find((c) => c.key === 'store_visits')).toMatchObject({ value: null, reason: expect.stringContaining('Shopify') })
    expect(JSON.stringify(r)).not.toContain('Rival')
  })

  test('with costs and expenses entered, net profit adds up day by day and in total', async () => {
    await api('put', '/analytics/costs', { shipping: { perOrder: 5, percent: 0 }, codFee: { perOrder: 2, percent: 0 }, paymentFee: { perOrder: 0, percent: 1 }, other: { perOrder: 0, percent: 0 } })
    const e = await api('post', '/analytics/expenses', { label: 'Lamp photos', category: 'marketing', amount: 30, repeats: 'once', startsOn: day(2), endsOn: null })
    const r = await report()
    // 250 gross − 25 shipping − 5.20 card fees (1% of 520) − 30 expenses. No COD fee: the parcel came back unpaid.
    expect(r.totals).toMatchObject({ grossProfit: 250, shippingCost: 25, codFees: 0, paymentFees: 5.2, expenses: 30, netProfit: 189.8 })
    expect(r.series.reduce((s, d) => s + (d.netProfit ?? 0), 0)).toBeCloseTo(189.8)
    expect(r.expenses).toEqual([{ category: 'marketing', amount: 30 }])
    expect((await rival.delete(`/api/v1/analytics/expenses/${e.id}`)).status).toBe(404)
    expect((await api('get', '/analytics/expenses', undefined, rival))).toEqual([])
    const costs = await t.db.auditLog.findFirst({ where: { action: 'analytics.costs_updated', businessId } })
    expect(costs).not.toBeNull()
  })

  test('a product without a cost stops the profit; entering the cost completes it', async () => {
    const o = await order(1, { items: [['Vase', 1, 60, null]] })
    const r = await report()
    expect(r.totals).toMatchObject({ netProfit: null, grossProfit: null })
    expect(r.completeness.missing.find((m) => m.key === 'product_cost')!.text).toContain('Vase')
    const missing = await api('get', '/analytics/product-costs', { show: 'missing' })
    expect(missing).toEqual([expect.objectContaining({ title: 'Vase', storeCost: null, ownerCost: null, sold: 1 })])
    expect((await rival.put(`/api/v1/analytics/product-costs/${product.Vase!.variant}`).send({ variantId: product.Vase!.variant, cost: 1 })).status).toBe(404)
    await api('put', `/analytics/product-costs/${product.Vase!.variant}`, { variantId: product.Vase!.variant, cost: 20 })
    const done = await report()
    expect(done.totals.netProfit).toBeCloseTo(189.8 + 60 - 20 - 5 - 0.6)
    expect(done.products.find((p) => p.title === 'Vase')).toMatchObject({ units: 1, cost: 20, profit: 40 })
    await t.db.order.delete({ where: { id: o.id } })
  })

  test('ad spend lowers net profit; an account in another currency is reported, not converted', async () => {
    const account = await t.db.metaAdAccount.create({ data: { businessId, externalId: '111222333', name: 'Ads', currency: 'USD', timezone: 'UTC' } as never })
    await t.db.integration.create({ data: { businessId, kind: 'meta_ads', status: 'connected', enabled: true, settings: { adAccountId: 'act_111222333' }, meta: { cursors: { insightsSince: day(60) } }, lastSyncAt: new Date() } })
    for (const [id, name] of [['c1', 'Winter sale'], ['c2', 'Quiet one']]) await t.db.campaign.create({ data: { businessId, adAccountId: (account as { id: string }).id, externalId: id, name, objective: 'OUTCOME_SALES', status: 'active', effectiveStatus: 'ACTIVE', dailyBudget: 10 } as never })
    const row = (entityId: string, ago: number, spend: number, purchases: number, purchaseValue: number) => t.db.insightDaily.create({ data: { businessId, level: 'campaign', entityId, date: new Date(`${day(ago)}T00:00:00Z`), spend, impressions: 1000, clicks: 20, purchases, purchaseValue } as never })
    await row('c1', 2, 20, 2, 200)
    await row('c1', 3, 20, 1, 100)
    await row('c2', 2, 10, 0, 0)
    await row('c1', 9, 10, 1, 100)

    t.app.get(MetaAdsService).reach = async () => ({ account: { reach: 1500, frequency: 2 }, campaigns: new Map([['c1', { reach: 900, frequency: 2.2 }]]) })
    const r = await report()
    expect(r.totals).toMatchObject({ adSpend: 50, roas: 6, netProfit: 139.8 })
    expect(r.campaigns).toEqual([expect.objectContaining({ name: 'Winter sale', spend: 40, revenue: 300, roas: 7.5, purchases: 3 }), expect.objectContaining({ name: 'Quiet one', spend: 10, roas: 0 })])

    const a = await api('get', '/ads/insights', { range: last7 })
    expect(a.totals).toMatchObject({ spend: 50, impressions: 3000, reach: 1500, frequency: 2, clicks: 60, ctr: 2, cpc: 0.83, cpm: 16.67, conversions: 3, costPerConversion: 16.67, conversionValue: 300, roas: 6 })
    expect(a.previous).toMatchObject({ spend: 10, reach: null })
    expect(a.campaigns[0]).toMatchObject({ name: 'Winter sale', reach: 900, previousSpend: 10, previousRoas: 10 })

    // Reach unavailable: said, not shown as zero. (Another period, so nothing is cached.)
    t.app.get(MetaAdsService).reach = async () => {
      throw new (await import('../../src/integrations/provider-http')).ProviderError('unavailable', 'Meta isn’t responding.', 503)
    }
    const b = await api('get', '/ads/insights', { range: { from: day(6), to: day(1) } })
    expect(b.totals.reach).toBeNull()
    expect(b.unavailable).toEqual([expect.objectContaining({ metric: 'Reach and frequency' })])

    await t.db.metaAdAccount.updateMany({ where: { businessId }, data: { currency: 'EUR' } })
    const eur = await report()
    expect(eur.totals).toMatchObject({ adSpend: null, netProfit: null })
    expect(eur.completeness.missing.find((m) => m.key === 'ad_spend')!.text).toContain('EUR')
    await t.db.metaAdAccount.updateMany({ where: { businessId }, data: { currency: 'USD' } })
    // Before the first day NEXORA has ad results for.
    expect((await report({ from: day(70), to: day(1) }, 'week')).totals.netProfit).toBeNull()
    // Too long a period is refused.
    expect((await owner.get('/api/v1/analytics/report').query({ range: JSON.stringify({ from: '2020-01-01', to: today }), granularity: 'day' })).status).toBe(400)
  })

  test('dashboard and activity use the same figures', async () => {
    const d = await api('get', '/dashboard/summary', { range: last7 })
    expect(d).toMatchObject({ orders: { total: { value: 5, previous: 2 }, cancelled: 1 }, revenue: { value: 620 }, profit: { value: 139.8 }, adSpend: { value: 50 }, roas: { value: 6 }, activeCampaigns: 2, sources: { shopify: true, meta: true, messaging: false } })
    expect(d.inventoryAlerts).toEqual([expect.objectContaining({ title: 'Lamp', available: 3 })])
    expect(Array.isArray(await api('get', '/dashboard/activity', { limit: 10 }))).toBe(true)
    expect((await api('get', '/dashboard/summary', { range: last7 }, rival)).revenue.value).toBe(2997)
  })

  /* --------------------------------------------------- insights & reports ---- */

  test('insights work without AI: facts from the records, and why there is no AI text', async () => {
    const i: Insights = await api('post', '/analytics/insights', { range: last7 })
    expect(i.observations.map((o) => o.title)).toEqual(expect.arrayContaining(['Sales rose 210% to $620.00', 'Net profit was $139.80', 'Only 3 left of Lamp', '“Winter sale” brings the best return']))
    expect(i.ai).toMatchObject({ summary: null, unavailable: expect.stringContaining('No AI provider is connected') })
    expect((await api('get', '/analytics/insights')).id).toBe(i.id)
    expect(await api('get', '/analytics/insights', undefined, rival)).toBeNull()
  })

  test('AI text with a figure that isn’t in the records is never shown; good advice names the facts behind it', async () => {
    await api('post', '/integrations/openai/connect', { kind: 'openai', credentials: { apiKey: ai.openaiKey } })
    ai.reply = () => ({ summary: 'You made $9,999.00 in profit!', suggestions: [{ title: 'Spend more', detail: 'It will double.', basedOn: ['o1'] }] })
    const bad: Insights = await api('post', '/analytics/insights', { range: last7 })
    expect(ai.calls).toHaveLength(2)
    expect(ai.last.prompt).toContain('9,999.00')
    expect(bad.ai).toMatchObject({ summary: null, suggestions: [], unavailable: expect.stringContaining('aren’t in your records') })

    ai.reset()
    ai.reply = () => ({ summary: 'Sales rose 210% to $620.00.', suggestions: [{ title: 'Order more lamps', detail: 'Only 3 are left.', basedOn: ['o1', 'o99'] }, { title: 'Expect $5,000 next week', detail: 'Trust me.', basedOn: ['o1'] }, { title: 'No base', detail: 'x', basedOn: ['o77'] }] })
    const good: Insights = await api('post', '/analytics/insights', { range: last7 })
    expect(good.ai.summary).toBe('Sales rose 210% to $620.00.')
    expect(good.ai.suggestions).toEqual([expect.objectContaining({ title: 'Order more lamps', basedOn: ['o1'] })])
    expect(ai.last.model).toBe('gpt-6.1-terra')
    // Nothing was changed on its own.
    expect(await t.db.adAction.count()).toBe(0)
  })

  test('every kind of report: saved, listed, exported as CSV and PDF, deleted; private to the business', async () => {
    ai.reply = () => ({ summary: 'A calm week.', suggestions: [] })
    const made: Report[] = []
    for (const kind of ['daily', 'weekly', 'monthly', 'sales', 'advertising', 'profit', 'support'] as const) made.push(await api('post', '/reports', { kind, range: last7 }))
    expect(await api('get', '/reports')).toHaveLength(7)
    const profit = made.find((r) => r.kind === 'profit')!
    const rows = profit.sections[0]!.table!.rows
    expect(rows.find((r) => r[0] === 'Sales')).toEqual(['Sales', 620, 200])
    expect(rows.find((r) => r[0] === 'Net profit')![1]).toBe(139.8)
    expect(profit.ai.summary).toBe('A calm week.')

    // A saved report keeps its figures when the records change later.
    await api('put', '/analytics/costs', { shipping: { perOrder: 6, percent: 0 }, codFee: null, paymentFee: { perOrder: 0, percent: 1 }, other: null })
    const again: Report = await api('get', `/reports/${profit.id}`)
    expect(again.sections).toEqual(profit.sections)
    await api('put', '/analytics/costs', { shipping: { perOrder: 5, percent: 0 }, codFee: { perOrder: 2, percent: 0 }, paymentFee: { perOrder: 0, percent: 1 }, other: { perOrder: 0, percent: 0 } })

    const csv = await owner.post(`/api/v1/reports/${profit.id}/export`).send({ id: profit.id, format: 'csv' })
    expect(csv.headers['content-type']).toContain('text/csv')
    expect(csv.headers['content-disposition']).toMatch(/attachment; filename="profit-report-.*\.csv"/)
    expect(csv.text).toContain('Net profit,139.8,')
    const pdf = await owner.post('/api/v1/analytics/export').send({ range: last7, format: 'pdf' }).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = []
      res.on('data', (c: Buffer) => parts.push(c))
      res.on('end', () => cb(null, Buffer.concat(parts)))
    })
    expect(pdf.headers['content-type']).toBe('application/pdf')
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-')

    for (const r of [await rival.get(`/api/v1/reports/${profit.id}`), await rival.post(`/api/v1/reports/${profit.id}/export`).send({ id: profit.id, format: 'csv' }), await rival.delete(`/api/v1/reports/${profit.id}`)]) expect(r.status).toBe(404)
    await api('delete', `/reports/${profit.id}`)
    expect(await api('get', '/reports')).toHaveLength(6)
  })

  test('scheduled reports are saved once and announced; the monthly one only on the 1st', async () => {
    ai.reply = () => ({ summary: 'Fine.', suggestions: [] })
    for (const key of ['business.weekly_report', 'business.monthly_report']) await api('put', `/automations/${key}/enabled`, { key, enabled: true })
    const engine = t.app.get(AutomationEngine)
    const run = async (type: 'schedule.weekly' | 'schedule.daily', key: string) => {
      await t.app.get(AutomationEventsService).emit(businessId, [{ type, subjectId: key, dedupeKey: `test:${key}:${Math.random()}`, payload: { date: today }, occurredAt: new Date() }] as never)
      let runs = 0
      for (const e of await t.db.automationEvent.findMany({ where: { status: 'pending' } })) runs += (await engine.dispatch(e.id)).runs
      for (const s of await t.db.automationStep.findMany({ where: { status: 'pending' } })) expect(await engine.runStep(s.id)).toBe('succeeded')
      return runs
    }
    expect(await run('schedule.weekly', 'business.weekly_report')).toBe(1)
    const saved = (await api('get', '/reports')).filter((r: { createdBy: string }) => r.createdBy === 'schedule')
    expect(saved).toEqual([expect.objectContaining({ kind: 'weekly', range: last7 })])
    const note = await t.db.notification.findFirstOrThrow({ where: { businessId, title: 'Weekly report' } })
    expect(note.href).toBe(`/reports/?id=${saved[0].id}`)
    expect(await run('schedule.daily', 'business.monthly_report')).toBe(today.endsWith('-01') ? 1 : 0)
  })

  /* ----------------------------------------------------------- assistant ---- */

  const ask = (question: string, threadId: string | null = null): Promise<AssistantAnswer> => api('post', '/assistant/ask', { threadId, question })

  test('“How much profit did I make?”: looks it up, answers with the record’s figure, shows the source', async () => {
    ai.script = [() => step({ action: 'look_up', lookups: [{ name: 'summary', ...last7, query: '' }] }), () => step({ answer: 'Your net profit was $139.80, from $620.00 in sales.', suggestions: ['What were my costs?'] })]
    const r = await ask('How much profit did I make last week?')
    expect(r.answer).toMatchObject({ verified: true, unverified: [], suggestions: ['What were my costs?'] })
    expect(r.answer.sources[0]!.facts).toContainEqual(expect.objectContaining({ label: 'Net profit (after every cost)', value: expect.stringContaining('$139.80') }))
    expect(ai.calls[0]!.prompt).toContain('Nothing was looked up yet')
    expect(ai.calls[1]!.prompt).not.toMatch(/Rival/)

    // The next question sees the conversation; its checked figures may be repeated.
    ai.script = [(c) => (expect(c.prompt).toContain('You: Your net profit was $139.80'), step({ answer: 'As I said, $139.80.' }))]
    const next = await ask('Say that again', r.thread.id)
    expect(next.answer.verified).toBe(true)
    expect(await api('get', `/assistant/threads/${r.thread.id}/messages`)).toHaveLength(4)
    expect((await rival.get(`/api/v1/assistant/threads/${r.thread.id}/messages`)).status).toBe(404)
    expect((await rival.post('/api/v1/assistant/ask').send({ threadId: r.thread.id, question: 'What did they say?' })).status).toBe(404)
    await api('delete', `/assistant/threads/${r.thread.id}`)
    expect(await api('get', '/assistant/threads')).toEqual([])
  })

  test('an invented figure is sent back once; if it stays, the answer is marked and the figure named', async () => {
    ai.reply = () => step({ answer: 'You made $5,432.10 today.' })
    const r = await ask('How are sales today?')
    expect(ai.calls).toHaveLength(2)
    expect(ai.last.prompt).toContain('not in the records: 5,432.10')
    expect(r.answer).toMatchObject({ verified: false, unverified: ['5,432.10'] })
  })

  test('it can’t act, and an answer claiming it did is never shown', async () => {
    ai.reply = () => step({ answer: 'Done. I have paused the campaign for you.' })
    const r = await owner.post('/api/v1/assistant/ask').send({ threadId: null, question: 'Pause my worst campaign' })
    expect(r.status).toBeGreaterThanOrEqual(500)
    expect(r.body.error.message).toContain('Nothing was changed')
    expect(await t.db.adAction.count()).toBe(0)
    ai.script = [() => step({ answer: 'I paused it.' }), () => step({ answer: 'I can’t change campaigns. Open Ads and switch it off there.' })]
    expect((await ask('Pause my worst campaign')).answer.text).toContain('Open Ads')
  })

  test('every lookup answers from this business only', async () => {
    const names = ['summary', 'products', 'ads', 'orders', 'messages', 'support', 'stock', 'approvals', 'connections', 'knowledge', 'ai_usage']
    ai.script = [0, 4, 8].map((i) => () => step({ action: 'look_up', lookups: names.slice(i, i + 4).map((name) => ({ name, ...last7, query: '' })) }))
    ai.reply = () => step({ answer: 'That is everything.' })
    const r = await ask('Tell me everything')
    expect(r.answer.sources).toHaveLength(11)
    const text = JSON.stringify(r.answer.sources)
    expect(text).not.toMatch(/Rival|999/)
    expect(text).not.toContain('4477009') // customers' phone numbers stay here
    expect(text).toMatch(/Order #20\d\d from Customer/)
    expect(text).toContain('Lamp')
  })

  /* ------------------------------------------------------------- ad text ---- */

  test('ad text uses the product’s own facts; invented claims are dropped', async () => {
    const media = await t.db.mediaAsset.create({ data: { businessId, kind: 'image', storageKey: 'x', name: 'x.jpg', mimeType: 'image/jpeg', bytes: 1 } as never })
    const brief = { productId: product.Lamp!.id, mediaId: (media as { id: string }).id, price: 100, dailyBudget: 10, durationDays: 5, countries: ['US'], objective: 'sales' }
    ai.reply = () => ({ primaryTexts: ['Meet the Lamp, $100.00.', 'Rated 4.9 by 2,000 customers!'], headlines: ['The Lamp', 'Now 50% off'], descriptions: ['Light up'], audience: { summary: 'People furnishing a home.', ageMin: 13, ageMax: 90, interests: ['Interior design'] }, tips: ['Show the lamp switched on.'] })
    const c = await api('post', '/ads/copy', brief)
    expect(c).toMatchObject({ primaryTexts: ['Meet the Lamp, $100.00.'], headlines: ['The Lamp'], audience: { ageMin: 18, ageMax: 65 } })
    expect((await rival.post('/api/v1/ads/copy').send(brief)).status).toBe(400)
    await api('put', '/automations/ads.copy/enabled', { key: 'ads.copy', enabled: false })
    expect((await owner.post('/api/v1/ads/copy').send(brief)).status).toBe(409)
  })
})
