/**
 * GraphQL operations for Shopify Admin API 2026-10. Field names were checked against the 2026-10
 * reference (December 2026): no deprecated fields are used (featuredMedia not featuredImage,
 * defaultEmailAddress/defaultPhoneNumber not email/phone on Customer, *PriceSet money bags,
 * InventoryItem.variants not .variant, orderCancelUserErrors not userErrors, countryCode/provinceCode
 * in MailingAddressInput, uri not callbackUrl in WebhookSubscriptionInput).
 *
 * Page sizes keep each query's cost well under Shopify's 1,000-point single-query limit.
 */

const MONEY = 'shopMoney { amount currencyCode }'

export const ADDRESS_FIELDS = 'name firstName lastName address1 address2 city province provinceCode zip country countryCodeV2 phone'

export const ORDER_FIELDS = `
  id legacyResourceId name createdAt updatedAt cancelledAt test
  displayFinancialStatus displayFulfillmentStatus paymentGatewayNames currencyCode
  subtotalPriceSet { ${MONEY} } totalShippingPriceSet { ${MONEY} } totalPriceSet { ${MONEY} }
  currentTotalPriceSet { ${MONEY} } currentTotalTaxSet { ${MONEY} } totalRefundedSet { ${MONEY} }
  email phone
  customer { id legacyResourceId displayName defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } }
  shippingAddress { ${ADDRESS_FIELDS} }
  lineItems(first: 30) { nodes { title quantity currentQuantity variantTitle sku originalUnitPriceSet { ${MONEY} } variant { id legacyResourceId } } }
  fulfillments(first: 5) { status displayStatus updatedAt trackingInfo(first: 1) { company number url } }
`

export const PRODUCT_FIELDS = `
  id legacyResourceId title handle onlineStoreUrl status updatedAt description productType
  featuredMedia { preview { image { url } } }
  variants(first: 50) { nodes { id legacyResourceId title sku price inventoryQuantity inventoryItem { id legacyResourceId unitCost { amount } } } }
`

export const CHECK = `query NexoraCheck {
  shop { name myshopifyDomain currencyCode ianaTimezone primaryDomain { url } }
  currentAppInstallation { accessScopes { handle } }
}`

/** Probes whether Shopify releases protected customer data (names, addresses) to this app. */
export const PROTECTED_PROBE = `query NexoraProtectedProbe {
  orders(first: 1, sortKey: CREATED_AT, reverse: true) { nodes { id customer { displayName } shippingAddress { address1 } } }
}`

export const ORDERS_PAGE = `query NexoraOrders($after: String, $query: String) {
  orders(first: 15, after: $after, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { ${ORDER_FIELDS} }
  }
}`

export const ORDER_BY_ID = `query NexoraOrder($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`

export const PRODUCTS_PAGE = `query NexoraProducts($after: String, $query: String) {
  products(first: 15, after: $after, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { ${PRODUCT_FIELDS} }
  }
}`

export const PRODUCT_BY_ID = `query NexoraProduct($id: ID!) { product(id: $id) { ${PRODUCT_FIELDS} } }`

export const INVENTORY_ITEM = `query NexoraInventoryItem($id: ID!) {
  inventoryItem(id: $id) { id variants(first: 10) { nodes { id legacyResourceId inventoryQuantity product { legacyResourceId } } } }
}`

export const WEBHOOKS_LIST = `query NexoraWebhooks {
  webhookSubscriptions(first: 50) { nodes { id topic uri } }
}`

export const WEBHOOK_CREATE = `mutation NexoraWebhookCreate($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
    webhookSubscription { id topic uri }
    userErrors { field message }
  }
}`

export const WEBHOOK_DELETE = `mutation NexoraWebhookDelete($id: ID!) {
  webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { field message } }
}`

export const ORDER_CANCEL = `mutation NexoraOrderCancel($orderId: ID!, $reason: OrderCancelReason!, $restock: Boolean!, $notifyCustomer: Boolean, $staffNote: String) {
  orderCancel(orderId: $orderId, reason: $reason, restock: $restock, notifyCustomer: $notifyCustomer, staffNote: $staffNote) {
    job { id done }
    orderCancelUserErrors { field message code }
  }
}`

export const ORDER_CANCELLED_AT = `query NexoraOrderCancelled($id: ID!) { order(id: $id) { id cancelledAt } }`

export const ORDER_UPDATE = `mutation NexoraOrderUpdate($input: OrderInput!) {
  orderUpdate(input: $input) {
    order { ${ORDER_FIELDS} }
    userErrors { field message }
  }
}`

/** Webhook topics NEXORA subscribes to, as WebhookSubscriptionTopic enum values. */
export const WEBHOOK_TOPICS = ['ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_CANCELLED', 'ORDERS_FULFILLED', 'PRODUCTS_UPDATE', 'INVENTORY_LEVELS_UPDATE', 'APP_UNINSTALLED'] as const

/* ------------------------------------------------------------------ shapes ---- */

export interface Money {
  shopMoney: { amount: string; currencyCode: string }
}

export interface ShopifyAddress {
  name: string | null
  firstName: string | null
  lastName: string | null
  address1: string | null
  address2: string | null
  city: string | null
  province: string | null
  provinceCode: string | null
  zip: string | null
  country: string | null
  countryCodeV2: string | null
  phone: string | null
}

export interface ShopifyOrder {
  id: string
  legacyResourceId: string
  name: string
  createdAt: string
  updatedAt: string
  cancelledAt: string | null
  test: boolean
  displayFinancialStatus: string | null
  displayFulfillmentStatus: string
  paymentGatewayNames: string[]
  currencyCode: string
  subtotalPriceSet: Money | null
  totalShippingPriceSet: Money | null
  totalPriceSet: Money | null
  /** After returns: lower than totalPriceSet also when nothing had been paid yet (cash on delivery). */
  currentTotalPriceSet: Money | null
  /** Tax still charged after refunds. */
  currentTotalTaxSet: Money | null
  totalRefundedSet: Money | null
  email: string | null
  phone: string | null
  customer: {
    id: string
    legacyResourceId: string
    displayName: string | null
    defaultEmailAddress: { emailAddress: string } | null
    defaultPhoneNumber: { phoneNumber: string } | null
  } | null
  shippingAddress: ShopifyAddress | null
  lineItems: { nodes: { title: string; quantity: number; /** Without refunded and removed units. */ currentQuantity: number; variantTitle: string | null; sku: string | null; originalUnitPriceSet: Money | null; variant: { id: string; legacyResourceId: string } | null }[] }
  fulfillments: { status: string; displayStatus: string | null; updatedAt: string | null; trackingInfo: { company: string | null; number: string | null; url: string | null }[] }[]
}

export interface ShopifyProduct {
  id: string
  legacyResourceId: string
  title: string
  handle: string
  onlineStoreUrl: string | null
  status: string
  updatedAt: string
  description: string | null
  productType: string | null
  featuredMedia: { preview: { image: { url: string } | null } | null } | null
  variants: {
    nodes: {
      id: string
      legacyResourceId: string
      title: string
      sku: string | null
      price: string
      inventoryQuantity: number | null
      inventoryItem: { id: string; legacyResourceId: string; unitCost: { amount: string } | null } | null
    }[]
  }
}

export interface PageInfo {
  hasNextPage: boolean
  endCursor: string | null
}
