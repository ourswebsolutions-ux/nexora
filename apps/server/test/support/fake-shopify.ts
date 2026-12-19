import type { ShopifyOrder, ShopifyProduct } from '../../src/integrations/shopify/shopify.queries'

/**
 * A SIMULATED Shopify store for tests: answers the token endpoint and the GraphQL operations NEXORA
 * sends (matched by operation name), from in-memory state. Tests built on it check NEXORA's own
 * logic — they are not a substitute for the live verification against a real dev store.
 */
export class FakeShopify {
  readonly domain: string
  clientId = 'client-id-test'
  clientSecret = 'shpss_test_secret_0123456789'
  scopes = ['read_orders', 'write_orders', 'read_products', 'read_inventory', 'read_customers']
  /** true: Shopify withholds customer fields (protected customer data not granted). */
  withholdCustomerData = false
  tokenError: { status: number; body: unknown } | null = null
  /** Next N GraphQL calls answer THROTTLED. */
  throttleNext = 0
  /** Next N GraphQL calls answer 503. */
  failNext = 0
  /** Polls before a requested cancellation shows as done. */
  cancelAfterPolls = 1
  orders = new Map<string, ShopifyOrder>()
  products = new Map<string, ShopifyProduct>()
  webhooks: { id: string; topic: string; uri: string }[] = []
  readonly calls: { op: string; variables: Record<string, unknown> }[] = []
  tokensIssued = 0
  private token = ''
  private pendingCancel = new Map<string, number>()

  constructor(domain = 'lumen-test.myshopify.com') {
    this.domain = domain
  }

  /** Revokes the current token (as when the app is reinstalled). */
  revokeToken(): void {
    this.token = 'revoked'
  }

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url)
    if (u.host !== this.domain) return json(404, { errors: 'Not Found' })
    if (u.pathname === '/admin/oauth/access_token') return this.tokenEndpoint(init)
    if (u.pathname === '/admin/api/2026-10/graphql.json') return this.graphql(init)
    return json(404, { errors: 'Not Found' })
  }

  private tokenEndpoint(init: RequestInit): Response {
    if (this.tokenError) return json(this.tokenError.status, this.tokenError.body)
    const headers = new Headers(init.headers)
    if (headers.get('content-type') !== 'application/x-www-form-urlencoded') return json(400, { error: 'invalid_request' })
    const form = new URLSearchParams(String(init.body))
    if (form.get('grant_type') !== 'client_credentials') return json(400, { error: 'unsupported_grant_type' })
    if (form.get('client_id') !== this.clientId || form.get('client_secret') !== this.clientSecret) return json(400, { error: 'invalid_client' })
    this.tokensIssued++
    this.token = `shpat_fake_${this.tokensIssued}_abcdef`
    return json(200, { access_token: this.token, scope: this.scopes.join(','), expires_in: 86399 })
  }

  private graphql(init: RequestInit): Response {
    const token = new Headers(init.headers).get('x-shopify-access-token')
    if (!token || token !== this.token) return json(401, { errors: '[API] Invalid API key or access token (unrecognized login or wrong password)' })
    if (this.failNext > 0) {
      this.failNext--
      return json(503, { errors: 'Service Unavailable' })
    }
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> }
    const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'anonymous'
    this.calls.push({ op, variables })
    const cost = { requestedQueryCost: 50, actualQueryCost: 20, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1980, restoreRate: 100 } }
    if (this.throttleNext > 0) {
      this.throttleNext--
      return json(200, { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { ...cost, throttleStatus: { ...cost.throttleStatus, currentlyAvailable: 40 } } } })
    }
    const ok = (data: unknown, errors?: unknown[]) => json(200, { data, ...(errors ? { errors } : {}), extensions: { cost } })

    switch (op) {
      case 'NexoraCheck':
        return ok({ shop: { name: 'Lumen Test', myshopifyDomain: this.domain, currencyCode: 'USD', ianaTimezone: 'America/New_York', primaryDomain: { url: 'https://lumen.example' } }, currentAppInstallation: { accessScopes: this.scopes.map((handle) => ({ handle })) } })
      case 'NexoraProtectedProbe': {
        const first = [...this.orders.values()][0]
        if (!first) return ok({ orders: { nodes: [] } })
        if (this.withholdCustomerData)
          return ok({ orders: { nodes: [{ id: first.id, customer: null, shippingAddress: null }] } }, [
            { message: 'This app is not approved to access the Customer object.', path: ['orders', 'nodes', 0, 'customer'], extensions: { code: 'ACCESS_DENIED' } }
          ])
        return ok({ orders: { nodes: [{ id: first.id, customer: { displayName: 'x' }, shippingAddress: { address1: 'x' } }] } })
      }
      case 'NexoraOrders':
        return ok({ orders: page(this.sortedByUpdate(this.orders), variables, (o) => this.view(o)) })
      case 'NexoraOrder': {
        const o = [...this.orders.values()].find((x) => x.id === variables.id)
        return ok({ order: o ? this.view(o) : null })
      }
      case 'NexoraProducts':
        return ok({ products: page(this.sortedByUpdate(this.products), variables, (p) => p) })
      case 'NexoraProduct':
        return ok({ product: [...this.products.values()].find((p) => p.id === variables.id) ?? null })
      case 'NexoraInventoryItem': {
        const itemId = String(variables.id)
        const nodes = [...this.products.values()].flatMap((p) =>
          p.variants.nodes.filter((v) => v.inventoryItem?.id === itemId).map((v) => ({ id: v.id, legacyResourceId: v.legacyResourceId, inventoryQuantity: v.inventoryQuantity, product: { legacyResourceId: p.legacyResourceId } }))
        )
        return ok({ inventoryItem: nodes.length ? { id: itemId, variants: { nodes } } : null })
      }
      case 'NexoraWebhooks':
        return ok({ webhookSubscriptions: { nodes: this.webhooks } })
      case 'NexoraWebhookCreate': {
        const sub = variables.sub as { uri: string }
        const w = { id: `gid://shopify/WebhookSubscription/${this.webhooks.length + 1}`, topic: String(variables.topic), uri: sub.uri }
        this.webhooks.push(w)
        return ok({ webhookSubscriptionCreate: { webhookSubscription: w, userErrors: [] } })
      }
      case 'NexoraWebhookDelete':
        this.webhooks = this.webhooks.filter((w) => w.id !== variables.id)
        return ok({ webhookSubscriptionDelete: { deletedWebhookSubscriptionId: variables.id, userErrors: [] } })
      case 'NexoraOrderCancel': {
        const o = [...this.orders.values()].find((x) => x.id === variables.orderId)
        if (!o) return ok({ orderCancel: { job: null, orderCancelUserErrors: [{ field: ['orderId'], message: 'Order does not exist', code: 'NOT_FOUND' }] } })
        if (o.cancelledAt) return ok({ orderCancel: { job: null, orderCancelUserErrors: [{ field: ['orderId'], message: 'Order has already been cancelled', code: 'INVALID' }] } })
        this.pendingCancel.set(o.legacyResourceId, this.cancelAfterPolls)
        return ok({ orderCancel: { job: { id: 'gid://shopify/Job/1', done: false }, orderCancelUserErrors: [] } })
      }
      case 'NexoraOrderCancelled': {
        const o = [...this.orders.values()].find((x) => x.id === variables.id)
        if (!o) return ok({ order: null })
        const left = this.pendingCancel.get(o.legacyResourceId)
        if (left !== undefined) {
          if (left <= 1) {
            this.pendingCancel.delete(o.legacyResourceId)
            this.update(o.legacyResourceId, { cancelledAt: new Date().toISOString() })
          } else this.pendingCancel.set(o.legacyResourceId, left - 1)
        }
        return ok({ order: { id: o.id, cancelledAt: this.orders.get(o.legacyResourceId)!.cancelledAt } })
      }
      case 'NexoraOrderUpdate': {
        const input = variables.input as { id: string; shippingAddress: Record<string, string | null> }
        const o = [...this.orders.values()].find((x) => x.id === input.id)
        if (!o) return ok({ orderUpdate: { order: null, userErrors: [{ field: ['id'], message: 'Order does not exist' }] } })
        if (input.shippingAddress.countryCode === 'XX') return ok({ orderUpdate: { order: null, userErrors: [{ field: ['shippingAddress', 'countryCode'], message: 'Country is not supported' }] } })
        const a = input.shippingAddress
        const updated = this.update(o.legacyResourceId, {
          shippingAddress: {
            name: [a.firstName, a.lastName].filter(Boolean).join(' '),
            firstName: a.firstName ?? null,
            lastName: a.lastName ?? null,
            address1: a.address1 ?? null,
            address2: a.address2 ?? null,
            city: a.city ?? null,
            // Shopify answers with the province's name, not its code.
            province: a.provinceCode === 'ENG' ? 'England' : (a.provinceCode ?? null),
            provinceCode: a.provinceCode ?? null,
            zip: a.zip ?? null,
            country: a.countryCode === 'GB' ? 'United Kingdom' : (a.countryCode ?? null),
            countryCodeV2: a.countryCode ?? null,
            phone: a.phone ?? null
          }
        })
        return ok({ orderUpdate: { order: this.view(updated), userErrors: [] } })
      }
      default:
        return ok(null, [{ message: `Unknown operation ${op}` }])
    }
  }

  /** What the API returns for an order, honouring protected-data withholding. */
  private view(o: ShopifyOrder): ShopifyOrder {
    return this.withholdCustomerData ? { ...o, customer: null, shippingAddress: null, email: null, phone: null } : o
  }

  private sortedByUpdate<T extends { updatedAt: string }>(m: Map<string, T>): T[] {
    return [...m.values()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  }

  /** Changes an order the way Shopify would, bumping updatedAt. */
  update(id: string, patch: Partial<ShopifyOrder>): ShopifyOrder {
    const prev = this.orders.get(id)!
    const next = { ...prev, ...patch, updatedAt: later(prev.updatedAt) }
    this.orders.set(id, next)
    return next
  }

  addOrder(o: ShopifyOrder): void {
    this.orders.set(o.legacyResourceId, o)
  }

  addProduct(p: ShopifyProduct): void {
    this.products.set(p.legacyResourceId, p)
  }
}

let clock = Date.parse('2026-12-01T10:00:00Z')
function later(prev: string): string {
  clock = Math.max(clock, Date.parse(prev)) + 1000
  return new Date(clock).toISOString()
}

function page<T extends { updatedAt: string }, V>(all: T[], variables: Record<string, unknown>, map: (x: T) => V) {
  const q = typeof variables.query === 'string' ? /updated_at:>='([^']+)'/.exec(variables.query)?.[1] : undefined
  const filtered = q ? all.filter((x) => x.updatedAt >= q) : all
  const start = typeof variables.after === 'string' ? Number(variables.after) : 0
  const size = 2
  const slice = filtered.slice(start, start + size)
  return { pageInfo: { hasNextPage: start + size < filtered.length, endCursor: String(start + size) }, nodes: slice.map(map) }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const money = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } })

export function makeOrder(n: number, o: Partial<ShopifyOrder> = {}): ShopifyOrder {
  const id = String(5_000_000_000_000_000 + n)
  return {
    id: `gid://shopify/Order/${id}`,
    legacyResourceId: id,
    name: `#${1000 + n}`,
    createdAt: new Date(Date.parse('2026-12-01T09:00:00Z') + n * 60_000).toISOString(),
    updatedAt: new Date(Date.parse('2026-12-01T09:00:00Z') + n * 60_000).toISOString(),
    cancelledAt: null,
    test: false,
    displayFinancialStatus: 'PENDING',
    displayFulfillmentStatus: 'UNFULFILLED',
    paymentGatewayNames: ['Cash on Delivery (COD)'],
    currencyCode: 'USD',
    subtotalPriceSet: money('40.00'),
    totalShippingPriceSet: money('5.00'),
    totalPriceSet: money('45.00'),
    currentTotalPriceSet: money('45.00'),
    currentTotalTaxSet: money('0.00'),
    totalRefundedSet: money('0.00'),
    email: `buyer${n}@example.com`,
    phone: null,
    customer: { id: `gid://shopify/Customer/${700 + n}`, legacyResourceId: String(700 + n), displayName: `Buyer ${n}`, defaultEmailAddress: { emailAddress: `buyer${n}@example.com` }, defaultPhoneNumber: { phoneNumber: '+44 7700 900123' } },
    shippingAddress: {
      name: `Buyer ${n}`,
      firstName: 'Buyer',
      lastName: String(n),
      address1: '1 High Street',
      address2: null,
      city: 'London',
      province: 'England',
      provinceCode: 'ENG',
      zip: 'N1 1AA',
      country: 'United Kingdom',
      countryCodeV2: 'GB',
      phone: '+44 7700 900123'
    },
    lineItems: { nodes: [{ title: 'Terracotta planter', quantity: 2, currentQuantity: 2, variantTitle: 'Large', sku: 'TP-L', originalUnitPriceSet: money('20.00'), variant: { id: 'gid://shopify/ProductVariant/9001', legacyResourceId: '9001' } }] },
    fulfillments: [],
    ...o
  }
}

export function makeProduct(n: number, stock = 10): ShopifyProduct {
  return {
    id: `gid://shopify/Product/${800 + n}`,
    legacyResourceId: String(800 + n),
    title: n === 1 ? 'Terracotta planter' : `Product ${n}`,
    handle: n === 1 ? 'terracotta-planter' : `product-${n}`,
    onlineStoreUrl: n === 1 ? 'https://lumen.example/products/terracotta-planter' : null,
    status: 'ACTIVE',
    updatedAt: new Date(Date.parse('2026-11-20T09:00:00Z') + n * 60_000).toISOString(),
    description: n === 1 ? 'A hand-made clay planter with a drainage hole.' : '',
    productType: n === 1 ? 'Planters' : '',
    featuredMedia: { preview: { image: { url: `https://cdn.example.com/p${n}.jpg` } } },
    variants: {
      nodes: [
        {
          id: `gid://shopify/ProductVariant/${9000 + n}`,
          legacyResourceId: String(9000 + n),
          title: 'Large',
          sku: `SKU-${n}`,
          price: '20.00',
          inventoryQuantity: stock,
          inventoryItem: { id: `gid://shopify/InventoryItem/${4_400_000_000_000_000 + n}`, legacyResourceId: String(4_400_000_000_000_000 + n), unitCost: { amount: '7.50' } }
        }
      ]
    }
  }
}
