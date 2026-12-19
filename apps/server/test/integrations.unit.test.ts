import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { Prisma } from '@nexora/db'
import { dailyEquivalent, sniffMedia } from '../src/ads/ads.service'
import { campaignStatus, objectiveOf, purchaseValue } from '../src/integrations/meta/meta-ads.service'
import { MetaClient, actId, fromMinor, toMinor, usageFromHeaders, type MetaError } from '../src/integrations/meta/meta.client'
import { ProviderError, providerRequest } from '../src/integrations/provider-http'
import { ShopifyClient, legacyId, type TokenCache } from '../src/integrations/shopify/shopify.client'
import { normalizePhone, orderFields, orderFulfillment, paymentMethod, splitName } from '../src/integrations/shopify/shopify.mapper'
import { parseJsonKeepingIds } from '../src/integrations/webhooks/json'
import { verifyMetaSignature, verifyShopifyHmac } from '../src/integrations/webhooks/signatures'
import { FakeShopify, makeOrder } from './support/fake-shopify'

/** All tests here are SIMULATED: no network, no real Shopify. */

describe('webhook signatures', () => {
  const body = Buffer.from('{"id":820982911946154508,"note":"héllo"}')
  const secret = 'shpss_test_secret'
  const good = createHmac('sha256', secret).update(body).digest('base64')

  test('Shopify: accepts the exact body, rejects tampering, wrong secret and junk', () => {
    expect(verifyShopifyHmac(body, good, secret)).toBe(true)
    expect(verifyShopifyHmac(Buffer.from(body.toString().replace('héllo', 'hello')), good, secret)).toBe(false)
    expect(verifyShopifyHmac(body, good, 'other-secret')).toBe(false)
    expect(verifyShopifyHmac(body, undefined, secret)).toBe(false)
    expect(verifyShopifyHmac(body, '', secret)).toBe(false)
    expect(verifyShopifyHmac(body, 'not base64 at all!!', secret)).toBe(false)
    expect(verifyShopifyHmac(body, good, '')).toBe(false)
  })

  test('Meta: sha256= hex signature', () => {
    const sig = `sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`
    expect(verifyMetaSignature(body, sig, 'app-secret')).toBe(true)
    expect(verifyMetaSignature(body, sig.replace('sha256=', 'sha1='), 'app-secret')).toBe(false)
    expect(verifyMetaSignature(body, sig, 'wrong')).toBe(false)
    expect(verifyMetaSignature(body, 'sha256=zz', 'app-secret')).toBe(false)
  })
})

describe('JSON with large ids', () => {
  test('keeps 16+ digit integers exact as strings, leaves strings and small numbers alone', () => {
    const v = parseJsonKeepingIds('{"id":820982911946154508,"n":-5,"f":1.5e3,"s":"id 820982911946154508, ok","a":[12345678901234567,1]}') as Record<string, unknown>
    expect(v.id).toBe('820982911946154508')
    expect(v.n).toBe(-5)
    expect(v.f).toBe(1500)
    expect(v.s).toBe('id 820982911946154508, ok')
    expect(v.a).toEqual(['12345678901234567', 1])
    expect(parseJsonKeepingIds('{"q":"a \\" 99999999999999999"}')).toEqual({ q: 'a " 99999999999999999' })
  })
})

describe('Shopify → NEXORA mapping', () => {
  test('payment method: COD gateways only', () => {
    expect(paymentMethod(['Cash on Delivery (COD)'])).toBe('cod')
    expect(paymentMethod(['shopify_payments'])).toBe('paid')
    expect(paymentMethod(['bogus'])).toBe('paid')
    expect(paymentMethod([])).toBe('paid')
  })

  test('fulfilment: the furthest shipment stage wins; cancelled shipments are ignored', () => {
    expect(orderFulfillment({ displayFulfillmentStatus: 'UNFULFILLED', fulfillments: [] })).toBe('unfulfilled')
    expect(orderFulfillment({ displayFulfillmentStatus: 'FULFILLED', fulfillments: [] })).toBe('fulfilled')
    const f = (displayStatus: string, status = 'SUCCESS') => ({ status, displayStatus, updatedAt: null, trackingInfo: [] })
    expect(orderFulfillment({ displayFulfillmentStatus: 'FULFILLED', fulfillments: [f('IN_TRANSIT'), f('DELIVERED')] })).toBe('delivered')
    expect(orderFulfillment({ displayFulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [f('DELIVERED', 'CANCELLED')] })).toBe('unfulfilled')
  })

  test('phones, names, money and order fields', () => {
    expect(normalizePhone('+44 7700-900 123')).toBe('+447700900123')
    expect(normalizePhone('12')).toBeNull()
    expect(splitName('Ada King Lovelace')).toEqual({ firstName: 'Ada King', lastName: 'Lovelace' })
    expect(splitName('Cher')).toEqual({ firstName: '', lastName: 'Cher' })
    const f = orderFields(makeOrder(1))
    expect(f).toMatchObject({ number: '#1001', total: '45.00', subtotal: '40.00', shipping: '5.00', paymentMethod: 'cod', itemsCount: 2, customerName: 'Buyer 1', phone: '+447700900123' })
    expect(f.shippingAddress).toMatchObject({ countryCode: 'GB', provinceCode: 'ENG', address2: '' })
    expect(legacyId('gid://shopify/Order/820982911946154508')).toBe('820982911946154508')
  })

  test('an order without customer data (withheld by Shopify) still maps', () => {
    const f = orderFields(makeOrder(2, { customer: null, shippingAddress: null, email: null, phone: null }))
    expect(f.customerName).toBe('')
    expect(f.phone).toBeNull()
    expect(f.shippingAddress.address1).toBe('')
  })
})

describe('provider HTTP', () => {
  const ok = () => new Response('{"ok":true}', { status: 200 })
  test('retries temporary failures, then succeeds', async () => {
    let n = 0
    const res = await providerRequest({ provider: 'Test', method: 'GET', url: 'https://x.example/a' }, async () => (++n < 3 ? new Response('busy', { status: 503 }) : ok()))
    expect(n).toBe(3)
    expect(res.data).toEqual({ ok: true })
  })

  test('does not retry a refused key, and says so plainly', async () => {
    let n = 0
    const err = await providerRequest({ provider: 'Test', method: 'GET', url: 'https://x.example/a?access_token=SECRET' }, async () => (n++, new Response('{}', { status: 401 }))).catch((e: unknown) => e)
    expect(n).toBe(1)
    expect(err).toBeInstanceOf(ProviderError)
    expect((err as ProviderError).kind).toBe('auth')
    // Query strings (which may hold tokens) never reach error details.
    expect((err as ProviderError).detail).not.toContain('SECRET')
  })

  test('a write with attempts: 1 is never repeated', async () => {
    let n = 0
    await providerRequest({ provider: 'Test', method: 'POST', url: 'https://x.example/a', attempts: 1, body: {} }, async () => (n++, new Response('', { status: 502 }))).catch(() => null)
    expect(n).toBe(1)
  })

  test('network failures become a plain message', async () => {
    const err = (await providerRequest({ provider: 'Test', method: 'GET', url: 'https://x.example/a', attempts: 1 }, async () => {
      throw new TypeError('fetch failed')
    }).catch((e: unknown) => e)) as ProviderError
    expect(err.kind).toBe('network')
    expect(err.userMessage).toMatch(/couldn’t reach Test/)
  })
})

describe('Shopify client (simulated store)', () => {
  function memoryCache(): TokenCache & { value: { value: string; expiresAt: Date | null } | null } {
    const c = {
      value: null as { value: string; expiresAt: Date | null } | null,
      get: async () => c.value,
      set: async (value: string, expiresAt: Date) => void (c.value = { value, expiresAt }),
      clear: async () => void (c.value = null)
    }
    return c
  }

  test('client-credentials token: fetched once, cached, renewed when Shopify stops accepting it', async () => {
    const shop = new FakeShopify()
    const cache = memoryCache()
    const client = new ShopifyClient({ storeDomain: shop.domain, clientId: shop.clientId, clientSecret: shop.clientSecret }, cache, { fetch: shop.fetch })
    await client.graphql('t', 'query NexoraCheck { shop { name } }')
    await client.graphql('t', 'query NexoraCheck { shop { name } }')
    expect(shop.tokensIssued).toBe(1)
    expect(cache.value?.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000)
    shop.revokeToken()
    await client.graphql('t', 'query NexoraCheck { shop { name } }')
    expect(shop.tokensIssued).toBe(2)
  })

  test('an expiring cached token is replaced before use', async () => {
    const shop = new FakeShopify()
    const cache = memoryCache()
    cache.value = { value: 'old', expiresAt: new Date(Date.now() + 60_000) }
    const client = new ShopifyClient({ storeDomain: shop.domain, clientId: shop.clientId, clientSecret: shop.clientSecret }, cache, { fetch: shop.fetch })
    await client.graphql('t', 'query NexoraCheck { shop { name } }')
    expect(shop.tokensIssued).toBe(1)
  })

  test('wrong secret and other-organization errors are explained', async () => {
    const shop = new FakeShopify()
    const client = new ShopifyClient({ storeDomain: shop.domain, clientId: shop.clientId, clientSecret: 'wrong' }, memoryCache(), { fetch: shop.fetch })
    const a = (await client.token().catch((e: unknown) => e)) as ProviderError
    expect(a.kind).toBe('auth')
    expect(a.userMessage).toMatch(/client ID or client secret/)
    shop.tokenError = { status: 400, body: { error: 'shop_not_permitted', error_description: 'Client credentials cannot be performed on this shop.' } }
    const b = (await client.token().catch((e: unknown) => e)) as ProviderError
    expect(b.userMessage).toMatch(/different organizations/)
  })

  test('throttling and temporary outages are waited out', async () => {
    const shop = new FakeShopify()
    const client = new ShopifyClient({ storeDomain: shop.domain, clientId: shop.clientId, clientSecret: shop.clientSecret }, memoryCache(), { fetch: shop.fetch })
    shop.throttleNext = 1
    shop.failNext = 1
    const r = await client.graphql<{ shop: { name: string } }>('t', 'query NexoraCheck { shop { name } }')
    expect(r.data.shop.name).toBe('Lumen Test')
  }, 20_000)

  test('withheld customer fields are reported, not treated as success or failure silently', async () => {
    const shop = new FakeShopify()
    shop.addOrder(makeOrder(1))
    shop.withholdCustomerData = true
    const client = new ShopifyClient({ storeDomain: shop.domain, clientId: shop.clientId, clientSecret: shop.clientSecret }, memoryCache(), { fetch: shop.fetch })
    const r = await client.graphql('t', 'query NexoraProtectedProbe { x }')
    expect(r.denied).toEqual(['orders.nodes.0.customer'])
  })

  test('a legacy shpat_ token is used as-is, without the token endpoint', async () => {
    const shop = new FakeShopify()
    const cache = memoryCache()
    await new ShopifyClient({ storeDomain: shop.domain, clientId: shop.clientId, clientSecret: shop.clientSecret }, cache, { fetch: shop.fetch }).token()
    const issued = cache.value!.value
    const legacy = new ShopifyClient({ storeDomain: shop.domain, accessToken: issued }, memoryCache(), { fetch: shop.fetch })
    await legacy.graphql('t', 'query NexoraCheck { shop { name } }')
    expect(shop.tokensIssued).toBe(1)
  })
})

describe('Meta Marketing API helpers', () => {
  const graphErr = (code: number, sub?: number, extra: object = {}) =>
    async () => new Response(JSON.stringify({ error: { message: 'x', type: 'OAuthException', code, error_subcode: sub, fbtrace_id: 't', ...extra } }), { status: 400, headers: { 'content-type': 'application/json' } })

  test('Meta errors become plain, specific messages', async () => {
    const call = (fetch: () => Promise<Response>): Promise<MetaError> => new MetaClient('tok', undefined, { fetch }).get('t', 'me').then(() => { throw new Error('expected a Meta error') }, (e: unknown) => e as MetaError)
    expect(await call(graphErr(190, 463))).toMatchObject({ kind: 'auth', code: 190, subcode: 463, userMessage: expect.stringMatching(/expired/) })
    expect(await call(graphErr(17))).toMatchObject({ kind: 'rate_limited' })
    expect(await call(graphErr(80004))).toMatchObject({ kind: 'rate_limited' })
    expect(await call(graphErr(200))).toMatchObject({ kind: 'permission' })
    expect(await call(graphErr(270))).toMatchObject({ kind: 'permission', userMessage: expect.stringMatching(/development access/) })
    expect(await call(graphErr(100, 1487891, { error_user_title: 'Bad', error_user_msg: 'Budget too low.' }))).toMatchObject({ kind: 'invalid', userMessage: 'Meta refused the request: Bad. Budget too low.' })
    const e = await call(graphErr(190))
    expect(e.detail).not.toContain('tok')
  })

  test('the token goes in the Authorization header with appsecret_proof, never in the URL', async () => {
    let seen: { url: string; auth: string | null } | null = null
    const fetch = async (url: string, init: RequestInit) => ((seen = { url, auth: new Headers(init.headers).get('authorization') }), new Response('{"id":"1"}', { status: 200 }))
    await new MetaClient('secret-token', 'app-secret', { fetch }).get('t', 'me', { fields: 'id' })
    expect(seen!.auth).toBe('Bearer secret-token')
    expect(seen!.url).not.toContain('secret-token')
    expect(new URL(seen!.url).searchParams.get('appsecret_proof')).toBe(createHmac('sha256', 'app-secret').update('secret-token').digest('hex'))
  })

  test('usage headers, budgets in minor units, ad account ids', () => {
    const h = new Headers({ 'x-business-use-case-usage': JSON.stringify({ '1': [{ call_count: 40, total_cputime: 91, total_time: 10, estimated_time_to_regain_access: 3 }] }), 'x-ad-account-usage': '{"acc_id_util_pct":50}' })
    expect(usageFromHeaders(h)).toEqual({ pct: 91, regainMinutes: 3 })
    expect(usageFromHeaders(new Headers({ 'x-business-use-case-usage': 'junk' }))).toEqual({ pct: 0, regainMinutes: 0 })
    expect(toMinor(12.34, 'USD')).toBe(1234)
    expect(toMinor(1500, 'JPY')).toBe(1500)
    expect(fromMinor('2000', 'GBP')).toBe(20)
    expect(fromMinor(undefined, 'GBP')).toBeNull()
    expect(actId('123')).toBe('act_123')
    expect(actId('act_123')).toBe('act_123')
  })

  test('purchases: the first reported type counts, never the sum of overlapping types', () => {
    expect(purchaseValue([{ action_type: 'purchase', value: '3' }, { action_type: 'omni_purchase', value: '3' }, { action_type: 'offsite_conversion.fb_pixel_purchase', value: '3' }])).toBe(3)
    expect(purchaseValue([{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '2' }, { action_type: 'link_click', value: '50' }])).toBe(2)
    expect(purchaseValue(undefined)).toBe(0)
  })

  test('campaign status as the owner sees it', () => {
    expect(campaignStatus('ACTIVE', null)).toBe('active')
    expect(campaignStatus('PENDING_REVIEW', null)).toBe('in_review')
    expect(campaignStatus('DISAPPROVED', null)).toBe('error')
    expect(campaignStatus('ADSET_PAUSED', null)).toBe('paused')
    expect(campaignStatus('ACTIVE', '2020-01-01T00:00:00Z')).toBe('ended')
    expect(objectiveOf('OUTCOME_SALES')).toBe('sales')
    expect(objectiveOf('LINK_CLICKS')).toBe('traffic')
    expect(objectiveOf('OUTCOME_LEADS')).toBe('leads')
  })

  test('uploads: the file type comes from its first bytes', () => {
    const b = (...n: number[]) => new Uint8Array([...n, ...new Array(16).fill(0)])
    expect(sniffMedia(b(0xff, 0xd8, 0xff, 0xe0))).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' })
    expect(sniffMedia(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toMatchObject({ kind: 'image', mimeType: 'image/png' })
    expect(sniffMedia(new Uint8Array([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0]))).toMatchObject({ kind: 'video', mimeType: 'video/quicktime' })
    expect(sniffMedia(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull()
    expect(sniffMedia(b(0x47, 0x49, 0x46, 0x38))).toBeNull()
  })

  test('a total budget counts as its daily share against the limits', () => {
    const d = (s: string) => new Date(s)
    expect(dailyEquivalent({ dailyBudget: null, lifetimeBudget: new Prisma.Decimal(100), startTime: d('2026-01-01'), stopTime: d('2026-01-11') })).toBe(10)
    expect(dailyEquivalent({ dailyBudget: new Prisma.Decimal(7), lifetimeBudget: null, startTime: null, stopTime: null })).toBe(7)
    expect(dailyEquivalent({ dailyBudget: null, lifetimeBudget: null, startTime: null, stopTime: null })).toBe(0)
  })
})
