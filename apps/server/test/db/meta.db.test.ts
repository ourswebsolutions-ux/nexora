import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { RecommendationsService } from '../../src/ads/recommendations.service'
import { MetaAdsService } from '../../src/integrations/meta/meta-ads.service'
import { ShopifyService } from '../../src/integrations/shopify/shopify.service'
import { JOB_QUEUE } from '../../src/queue/job-queue'
import { FakeQueue, startApp, type TestApp } from '../support/app'
import { createTestDatabase, hasDatabase, type TestDatabase } from '../support/db'
import { FakeMeta } from '../support/fake-meta'

const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3])
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), Buffer.alloc(64)])

/**
 * Meta Ads against MySQL and a SIMULATED Graph API (test/support/fake-meta.ts). These prove NEXORA's
 * own behaviour — selection, storage, spending limits, confirmation of every change, honesty of
 * results. Live verification with a real ad account is a separate, manual step (PHASE_3_REPORT).
 */
describe.skipIf(!hasDatabase)('Meta Ads integration (simulated Meta, real MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  let owner: ReturnType<TestApp['browser']>
  let businessId = ''
  let mediaDir = ''
  const meta = new FakeMeta()
  const range = () => JSON.stringify({ from: day(-6), to: day(0) })

  const connect = (credentials: Record<string, string> = { accessToken: meta.token }, settings: Record<string, string> = {}) =>
    owner.post('/api/v1/integrations/meta_ads/connect').send({ kind: 'meta_ads', credentials, settings })
  const svc = () => t.app.get(MetaAdsService)
  const campaignId = async (externalId: string) => (await t.db.campaign.findFirstOrThrow({ where: { externalId } })).id
  const guard = (g: object) => owner.put('/api/v1/ads/guard').send({ mode: 'approval', dailyCap: 100, monthlyCap: 2000, maxBudgetIncreasePct: 20, ...g })

  beforeAll(async () => {
    db = await createTestDatabase()
    mediaDir = await mkdtemp(join(tmpdir(), 'nexora-media-'))
    t = await startApp({ DATABASE_URL: db.url, MEDIA_DIR: mediaDir })
    svc().fetchImpl = meta.fetch
    svc().videoWaitMs = 5_000
    meta.videoPolls = 0
    owner = t.browser()
    const r = await owner.post('/api/v1/auth/setup').send({ businessName: 'Lumen Home', ownerName: 'Sam', email: 'sam@lumen.example', password: 'owner passphrase 1', currency: 'USD', timezone: 'UTC', country: 'US' })
    expect(r.status).toBe(200)
    businessId = (await t.db.business.findFirstOrThrow()).id
    meta.addCampaign({ id: '120001', name: 'Spring sale', daily_budget: '2000', adsets: [{ id: 'as1', effective_status: 'ACTIVE' }] })
    meta.addCampaign({ id: '120002', name: 'Retargeting', status: 'PAUSED', effective_status: 'PAUSED', adsets: [{ id: 'as2', daily_budget: '500', effective_status: 'ACTIVE' }, { id: 'as3', daily_budget: '700', effective_status: 'ACTIVE' }] })
    meta.addCampaign({ id: '120003', name: 'Old promo', objective: 'OUTCOME_TRAFFIC', status: 'ACTIVE', effective_status: 'DISAPPROVED', daily_budget: '1000' })
    meta.insights = [
      { campaign_id: '120001', date_start: day(-1), spend: '12.50', impressions: '1000', clicks: '40', actions: [{ action_type: 'omni_purchase', value: '2' }, { action_type: 'purchase', value: '2' }, { action_type: 'offsite_conversion.fb_pixel_purchase', value: '2' }], action_values: [{ action_type: 'omni_purchase', value: '80.00' }, { action_type: 'purchase', value: '80.00' }] },
      { campaign_id: '120001', date_start: day(0), spend: '7.50', impressions: '500', clicks: '10' },
      { campaign_id: '120002', date_start: day(-2), spend: '3.00', impressions: '200', clicks: '4', actions: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '1' }], action_values: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '25.00' }] }
    ]
  })

  afterAll(async () => {
    await t?.close()
    await db?.drop()
    if (mediaDir) await rm(mediaDir, { recursive: true, force: true })
  })

  test('expired token: not connected, and the owner is told exactly what to do', async () => {
    meta.expired = true
    const r = await connect()
    meta.expired = false
    expect(r.status).toBe(200)
    expect(r.body.status).toBe('error')
    expect(r.body.lastError).toMatch(/expired.*system user token/)
    const ads = await owner.get('/api/v1/ads/campaigns').query({ range: range() })
    expect(ads.body).toEqual([])
  })

  test('connect: one ad account and one Page are chosen automatically; permissions and token facts reported', async () => {
    const queue = t.app.get<FakeQueue>(JOB_QUEUE)
    const before = queue.enqueued.length
    const r = await connect({ accessToken: meta.token, appSecret: meta.appSecret }, { appId: meta.appId })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ status: 'connected', lastError: null, account: 'Lumen Ads · act_111222333' })
    expect(r.body.settings).toMatchObject({ adAccountId: 'act_111222333', pageId: '5550001', appId: meta.appId })
    expect(r.body.permissions.every((p: { granted: boolean }) => p.granted)).toBe(true)
    // Never-expiring system user token and matching app: no warnings.
    expect(r.body.notes.filter((n: { tone: string }) => n.tone === 'warning')).toEqual([])
    expect(JSON.stringify(r.body)).not.toContain(meta.token)
    expect(JSON.stringify(r.body)).not.toContain(meta.appSecret)
    expect(queue.enqueued.slice(before)).toEqual([{ job: 'MetaSyncJob', args: [businessId, 'full'] }])
    // appsecret_proof is sent once the secret is known; the token never goes in a URL.
    const call = meta.calls.findLast((c) => c.path === 'me')
    expect(call?.params.appsecret_proof).toMatch(/^[a-f0-9]{64}$/)
    expect(call?.params.access_token).toBeUndefined()
  })

  test('several ad accounts: nothing is guessed; the owner chooses from the list', async () => {
    meta.accounts.push({ id: 'act_444555666', account_id: '444555666', name: 'Second brand', currency: 'EUR', timezone_name: 'Europe/Paris', account_status: 2 })
    const choices = await owner.get('/api/v1/integrations/meta_ads/choices').query({ kind: 'meta_ads' })
    expect(choices.status).toBe(200)
    const acc = choices.body.find((c: { key: string }) => c.key === 'adAccountId')
    expect(acc.value).toBe('act_111222333')
    expect(acc.options.map((o: { value: string }) => o.value)).toEqual(['act_111222333', 'act_444555666'])
    expect(acc.options[1].detail).toMatch(/disabled/)
    expect(choices.body.find((c: { key: string }) => c.key === 'instagramAccountId').options[0]).toMatchObject({ value: '1784000111', label: '@lumenhome' })
    meta.accounts.pop()
  })

  test('a token that expires soon is connected, with a clear warning', async () => {
    meta.expiresAt = Math.floor(Date.now() / 1000) + 5 * 86_400
    const r = await owner.post('/api/v1/integrations/meta_ads/test').send({ kind: 'meta_ads' })
    meta.expiresAt = 0
    expect(r.body.ok).toBe(true)
    const list = await owner.get('/api/v1/integrations')
    const m = list.body.find((i: { kind: string }) => i.kind === 'meta_ads')
    expect(m.notes.map((n: { text: string }) => n.text).join(' ')).toMatch(/expires in 5 days/)
  })

  test('sync: campaigns, budgets (campaign or ad set level) and daily results; purchases are never double counted', async () => {
    const r = await svc().sync(businessId, { full: true })
    expect(r).toEqual({ campaigns: 3, insightRows: 3 })
    const again = await svc().sync(businessId, { full: true })
    expect(again.campaigns).toBe(3)
    expect(await t.db.campaign.count()).toBe(3)
    expect(await t.db.insightDaily.count()).toBe(3)

    const list = await owner.get('/api/v1/ads/campaigns').query({ range: range() })
    expect(list.status).toBe(200)
    const byName = Object.fromEntries(list.body.map((c: { name: string }) => [c.name, c]))
    expect(byName['Spring sale']).toMatchObject({ status: 'active', dailyBudget: 20, budgetLevel: 'campaign', spend: 20, purchases: 2, revenue: 80, roas: 4, objective: 'sales' })
    expect(byName.Retargeting).toMatchObject({ status: 'paused', dailyBudget: 12, budgetLevel: 'adset', purchases: 1, revenue: 25 })
    expect(byName['Old promo']).toMatchObject({ status: 'error', objective: 'traffic' })
    expect(byName['Old promo'].statusDetail).toMatch(/rejected/)

    const o = await owner.get('/api/v1/ads/overview').query({ range: range() })
    expect(o.status).toBe(200)
    expect(o.body).toMatchObject({ spend: 23, revenue: 105, purchases: 3, impressions: 1700, clicks: 54, spendToday: 7.5 })
    expect(o.body.series).toHaveLength(7)
  })

  test('switching on is refused until spending limits are set, and when it would go over them', async () => {
    const id = await campaignId('120002')
    let r = await owner.put(`/api/v1/ads/campaigns/${id}/status`).send({ status: 'active' })
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/Set your daily and monthly ad spending limits/)
    // Active: Spring sale 20 + Old promo (error, not spending) → turning on 12 more would need 32.
    await guard({ dailyCap: 30 })
    r = await owner.put(`/api/v1/ads/campaigns/${id}/status`).send({ status: 'active' })
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/32\.00, above your daily limit of 30\.00/)
    expect(meta.campaigns.get('120002')!.status).toBe('PAUSED')
  })

  test('switching on and off goes to Meta and is reported only once Meta shows it', async () => {
    await guard({})
    const id = await campaignId('120002')
    let r = await owner.put(`/api/v1/ads/campaigns/${id}/status`).send({ status: 'active' })
    expect(r.status).toBe(200)
    expect(r.body.campaign.status).toBe('active')
    expect(r.body.message).toMatch(/Meta confirmed/)
    expect(meta.campaigns.get('120002')!.status).toBe('ACTIVE')

    // Meta answers "success" but doesn't apply it: NEXORA must not claim it worked.
    meta.ignoreWrites = true
    r = await owner.put(`/api/v1/ads/campaigns/${id}/status`).send({ status: 'paused' })
    meta.ignoreWrites = false
    expect(r.status).toBe(502)
    expect(r.body.error.message).toMatch(/still shows the old status/)
    expect((await t.db.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('active')

    r = await owner.put(`/api/v1/ads/campaigns/${id}/status`).send({ status: 'paused' })
    expect(r.body.campaign.status).toBe('paused')
    const actions = await t.db.adAction.findMany({ where: { campaignId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    expect(actions.map((a) => a.status)).toEqual(['executed', 'failed', 'executed'])
    expect(await t.db.auditLog.count({ where: { action: { in: ['ads.campaign_activated', 'ads.campaign_paused'] } } })).toBe(2)
  })

  test('budget changes: limited by the max increase, only for campaign budgets, confirmed by Meta', async () => {
    const spring = await campaignId('120001')
    let r = await owner.patch(`/api/v1/ads/campaigns/${spring}`).send({ dailyBudget: 30 })
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/50% increase is above your limit of 20%/)
    r = await owner.patch(`/api/v1/ads/campaigns/${spring}`).send({ dailyBudget: 24 })
    expect(r.status).toBe(200)
    expect(r.body.campaign.dailyBudget).toBe(24)
    expect(meta.campaigns.get('120001')!.daily_budget).toBe('2400')
    r = await owner.patch(`/api/v1/ads/campaigns/${spring}`).send({ dailyBudget: 5, name: 'Spring sale — small' })
    expect(r.status).toBe(200)
    expect(r.body.campaign).toMatchObject({ dailyBudget: 5, name: 'Spring sale — small' })

    const retarget = await campaignId('120002')
    r = await owner.patch(`/api/v1/ads/campaigns/${retarget}`).send({ dailyBudget: 10 })
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/set per ad set/)
  })

  test('media upload: type comes from the file itself; files are private to the business', async () => {
    let r = await owner.post('/api/v1/ads/media').attach('file', Buffer.from('<svg onload=alert(1)>'), { filename: 'photo.png', contentType: 'image/png' })
    expect(r.status).toBe(400)
    expect(r.body.error.message).toMatch(/JPG or PNG photo, or an MP4 or MOV video/)
    expect(await readdir(mediaDir)).toEqual([])

    r = await owner.post('/api/v1/ads/media').attach('file', PNG, { filename: 'vase.png', contentType: 'image/png' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ kind: 'image', name: 'vase.png', size: PNG.length })
    const file = await owner.get(r.body.url)
    expect(file.status).toBe(200)
    expect(file.headers['content-type']).toBe('image/png')
    expect(Buffer.compare(file.body as Buffer, PNG)).toBe(0)
    expect((await t.http.get(r.body.url)).status).toBe(401)
  })

  test('create an ad: campaign → ad set → creative → ad, all paused, then switched on within the limits', async () => {
    const store = await t.db.store.create({ data: { businessId, domain: 'lumen.myshopify.com', url: 'https://lumen.example', currency: 'USD', timezone: 'UTC', name: 'Lumen' } })
    const product = await t.db.product.create({ data: { businessId, storeId: store.id, shopifyId: '77', title: 'Linen throw', status: 'active', handle: 'linen-throw' } })
    const media = await owner.post('/api/v1/ads/media').attach('file', MP4, { filename: 'throw.mp4', contentType: 'video/mp4' })
    expect(media.body.kind).toBe('video')
    const input = {
      productId: product.id,
      mediaId: media.body.id,
      price: 49,
      dailyBudget: 15,
      durationDays: 7,
      countries: ['gb'],
      objective: 'traffic',
      name: 'Linen throw — launch',
      primaryText: 'Soft, natural linen.',
      headline: 'Linen throw',
      description: '',
      action: 'publish'
    }
    // Sales ads need a pixel: refused before anything is created in Meta.
    let r = await owner.post('/api/v1/ads/campaigns').send({ ...input, objective: 'sales' })
    expect(r.status).toBe(502)
    expect(r.body.error.message).toMatch(/pixel/)
    expect(meta.created.filter((c) => c.kind === 'campaigns')).toEqual([])

    r = await owner.post('/api/v1/ads/campaigns').send(input)
    expect(r.status).toBe(200)
    expect(r.body.message).toMatch(/Meta reviews new ads/)
    expect(r.body.campaign).toMatchObject({ name: 'Linen throw — launch', status: 'in_review', dailyBudget: 15 })
    const kinds = meta.created.map((c) => c.kind)
    expect(kinds).toEqual(['advideos', 'campaigns', 'adsets', 'adcreatives', 'ads'])
    const camp = meta.created.find((c) => c.kind === 'campaigns')!.params
    expect(camp).toMatchObject({ status: 'PAUSED', objective: 'OUTCOME_TRAFFIC', daily_budget: '1500', special_ad_categories: '[]' })
    const adset = meta.created.find((c) => c.kind === 'adsets')!.params
    expect(JSON.parse(adset.targeting!)).toMatchObject({ geo_locations: { countries: ['GB'] } })
    const creative = JSON.parse(meta.created.find((c) => c.kind === 'adcreatives')!.params.object_story_spec!)
    expect(creative).toMatchObject({ page_id: '5550001', video_data: { call_to_action: { type: 'SHOP_NOW', value: { link: 'https://lumen.example/products/linen-throw' } } } })
    const stored = await t.db.campaign.findFirstOrThrow({ where: { name: 'Linen throw — launch' } })
    expect(stored.createdByNexora).toBe(true)
    // The video is stored against the ad account so it isn't uploaded twice.
    expect((await t.db.mediaAsset.findUniqueOrThrow({ where: { id: media.body.id } })).metaVideoId).toMatch(/^v\d+$/)
  })

  test('a failed step leaves nothing half-built in Meta, and the owner sees Meta’s reason', async () => {
    const product = await t.db.product.findFirstOrThrow({ where: { handle: 'linen-throw' } })
    const media = await t.db.mediaAsset.findFirstOrThrow({ where: { kind: 'video' } })
    const before = meta.campaigns.size
    meta.failWrite = { path: /adcreatives$/, code: 100, message: 'Invalid parameter', subcode: 1487891, userMsg: 'The video is too short for this placement.' }
    const r = await owner.post('/api/v1/ads/campaigns').send({ productId: product.id, mediaId: media.id, price: 49, dailyBudget: 5, durationDays: 3, countries: ['GB'], objective: 'traffic', name: 'Will fail', primaryText: 'x', headline: 'y', description: '', action: 'draft' })
    expect(r.status).toBe(502)
    expect(r.body.error.message).toMatch(/too short/)
    expect(meta.campaigns.size).toBe(before)
    expect(await t.db.campaign.count({ where: { name: 'Will fail' } })).toBe(0)
    // Every attempt is recorded with its reason (the earlier "needs a pixel" one too).
    const failed = await t.db.adAction.findMany({ where: { kind: 'create', status: 'failed' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    expect(failed.map((f) => f.error)).toEqual([expect.stringMatching(/pixel/), expect.stringMatching(/too short/)])
  })

  test('approving a suggestion changes Meta within the limits; a blocked or outdated one changes nothing', async () => {
    const recs = t.app.get(RecommendationsService)
    const spring = await campaignId('120001') // 5.00 a day since the budget test
    const decide = (id: string, decision: 'approve' | 'reject') => owner.post(`/api/v1/ads/recommendations/${id}/decision`).send({ id, decision })
    const budget = () => meta.campaigns.get('120001')!.daily_budget
    const raise = (to: number) => recs.suggest(businessId, { kind: 'increase_budget', campaignId: spring, to, reason: 'It sells well.', source: 'test' })

    // Above the 20% limit: blocked with the reason, nothing sent to Meta. It can still be dismissed.
    await guard({})
    const big = await raise(8)
    let r = await decide(big.id, 'approve')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ status: 'blocked', blockedReason: expect.stringMatching(/above your limit of 20%/) })
    expect(budget()).toBe('500')
    // After raising the limit, the same suggestion can be approved.
    await guard({ maxBudgetIncreasePct: 60 })
    r = await decide(big.id, 'approve')
    expect(r.body).toMatchObject({ status: 'executed', blockedReason: null })
    expect(budget()).toBe('800')
    expect((await decide(big.id, 'approve')).status).toBe(409)

    // Suggested from 8.00; the owner changed it meanwhile: not applied, then dismissed.
    const old = await raise(9)
    expect((await owner.patch(`/api/v1/ads/campaigns/${spring}`).send({ dailyBudget: 6 })).status).toBe(200)
    r = await decide(old.id, 'approve')
    expect(r.body).toMatchObject({ status: 'blocked', blockedReason: expect.stringMatching(/changed after this was suggested/) })
    expect(budget()).toBe('600')
    expect((await decide(old.id, 'reject')).body.status).toBe('rejected')

    // Meta doesn't apply the pause: not reported as done, and still waiting for the owner.
    const pause = await recs.suggest(businessId, { kind: 'pause', campaignId: spring, reason: 'No sales.', source: 'test' })
    meta.ignoreWrites = true
    r = await decide(pause.id, 'approve')
    meta.ignoreWrites = false
    expect(r.status).toBe(502)
    expect((await owner.get('/api/v1/ads/recommendations')).body.find((x: { id: string }) => x.id === pause.id).status).toBe('pending')
    r = await decide(pause.id, 'approve')
    expect(r.body.status).toBe('executed')
    expect(meta.campaigns.get('120001')!.status).toBe('PAUSED')
  })

  test('disconnect: keys deleted, campaigns hidden, changes refused; Shopify untouched', async () => {
    const shopify = t.app.get(ShopifyService)
    expect(shopify).toBeDefined()
    const r = await owner.post('/api/v1/integrations/meta_ads/disconnect').send({ kind: 'meta_ads' })
    expect(r.body.status).toBe('disconnected')
    expect(await t.db.credential.count({ where: { integration: { kind: 'meta_ads' } } })).toBe(0)
    expect((await owner.get('/api/v1/ads/campaigns').query({ range: range() })).body).toEqual([])
    const id = await campaignId('120001')
    const s = await owner.put(`/api/v1/ads/campaigns/${id}/status`).send({ status: 'paused' })
    expect(s.status).toBe(502)
    expect(s.body.error.message).toMatch(/Connect Meta Ads first/)
  })
})
