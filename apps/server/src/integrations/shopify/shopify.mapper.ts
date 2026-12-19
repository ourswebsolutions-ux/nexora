import type { FulfillmentStatus, PaymentMethod } from '@nexora/db'
import type { ShopifyAddress, ShopifyOrder } from './shopify.queries'

/** Pure translation from Shopify's data to NEXORA's — no I/O, unit-tested on its own. */

const RANK: Record<FulfillmentStatus, number> = { unfulfilled: 0, label_created: 1, fulfilled: 2, in_transit: 3, delivered: 4, returned: 5 }

/** Shopify FulfillmentDisplayStatus → NEXORA fulfilment stage (null: says nothing about progress). */
export function fulfillmentStage(displayStatus: string | null | undefined): FulfillmentStatus | null {
  switch (displayStatus) {
    case 'DELIVERED':
    case 'PICKED_UP':
      return 'delivered'
    case 'IN_TRANSIT':
    case 'OUT_FOR_DELIVERY':
    case 'ATTEMPTED_DELIVERY':
    case 'READY_FOR_PICKUP':
      return 'in_transit'
    case 'LABEL_PRINTED':
    case 'LABEL_PURCHASED':
      return 'label_created'
    case 'FULFILLED':
    case 'MARKED_AS_FULFILLED':
    case 'CONFIRMED':
    case 'SUBMITTED':
      return 'fulfilled'
    default:
      return null
  }
}

/** The furthest stage any shipment of the order has reached. */
export function orderFulfillment(o: Pick<ShopifyOrder, 'displayFulfillmentStatus' | 'fulfillments'>): FulfillmentStatus {
  let best: FulfillmentStatus = o.displayFulfillmentStatus === 'FULFILLED' ? 'fulfilled' : 'unfulfilled'
  for (const f of o.fulfillments ?? []) {
    if (f.status === 'CANCELLED' || f.status === 'ERROR' || f.status === 'FAILURE') continue
    const s = fulfillmentStage(f.displayStatus) ?? (f.status === 'SUCCESS' ? 'fulfilled' : null)
    if (s && RANK[s] > RANK[best]) best = s
  }
  return best
}

/** Cash on delivery when Shopify names a COD gateway; everything else counts as paid online. */
export function paymentMethod(gateways: string[] | null | undefined): PaymentMethod {
  return (gateways ?? []).some((g) => /cash on delivery|\bcod\b/i.test(g)) ? 'cod' : 'paid'
}

export function money(m: { shopMoney: { amount: string } } | null | undefined): string {
  const n = Number(m?.shopMoney.amount ?? 0)
  return Number.isFinite(n) ? n.toFixed(2) : '0.00'
}

/** Keeps a leading + and digits only: "+44 7700-900 123" → "+447700900123". */
export function normalizePhone(p: string | null | undefined): string | null {
  if (!p) return null
  const digits = p.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '')
  return digits.replace(/\+/g, '').length >= 6 ? digits.slice(0, 32) : null
}

export interface StoredAddress {
  name: string
  address1: string
  address2: string
  city: string
  province: string
  provinceCode: string
  zip: string
  country: string
  countryCode: string
  phone: string
}

export function storedAddress(a: ShopifyAddress | null | undefined): StoredAddress {
  const name = a?.name ?? [a?.firstName, a?.lastName].filter(Boolean).join(' ')
  return {
    name: name ?? '',
    address1: a?.address1 ?? '',
    address2: a?.address2 ?? '',
    city: a?.city ?? '',
    province: a?.province ?? '',
    provinceCode: a?.provinceCode ?? '',
    zip: a?.zip ?? '',
    country: a?.country ?? '',
    countryCode: a?.countryCodeV2 ?? '',
    phone: a?.phone ?? ''
  }
}

/** Refunded money, or the value of returned goods when that is more (an unpaid order that came back). */
function givenBack(o: ShopifyOrder): string | null {
  if (!o.totalRefundedSet) return null
  const returned = o.currentTotalPriceSet ? Number(money(o.totalPriceSet)) - Number(money(o.currentTotalPriceSet)) : 0
  return Math.max(Number(money(o.totalRefundedSet)), returned, 0).toFixed(2)
}

/** Order columns NEXORA keeps, from one Shopify order. */
export function orderFields(o: ShopifyOrder) {
  const address = storedAddress(o.shippingAddress)
  const items = o.lineItems?.nodes ?? []
  return {
    number: o.name.slice(0, 32),
    currency: o.currencyCode,
    subtotal: money(o.subtotalPriceSet),
    shipping: money(o.totalShippingPriceSet),
    total: money(o.totalPriceSet),
    // Null when Shopify didn't say: profit then reports it as unknown instead of zero.
    tax: o.currentTotalTaxSet ? money(o.currentTotalTaxSet) : null,
    refunded: givenBack(o),
    paymentMethod: paymentMethod(o.paymentGatewayNames),
    financialStatus: (o.displayFinancialStatus ?? '').slice(0, 32),
    email: o.email?.slice(0, 191) ?? o.customer?.defaultEmailAddress?.emailAddress.slice(0, 191) ?? null,
    phone: normalizePhone(o.phone) ?? normalizePhone(address.phone) ?? normalizePhone(o.customer?.defaultPhoneNumber?.phoneNumber),
    customerName: (o.customer?.displayName || address.name || '').slice(0, 191),
    itemsCount: items.reduce((n, i) => n + (i.quantity ?? 0), 0),
    isTest: o.test,
    cancelledAt: o.cancelledAt ? new Date(o.cancelledAt) : null,
    shopifyUpdatedAt: new Date(o.updatedAt),
    fulfillment: orderFulfillment(o),
    shippingAddress: address,
    placedAt: new Date(o.createdAt)
  }
}

/** Splits "Ada Lovelace" for Shopify's firstName / lastName. */
export function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/)
  if (parts.length <= 1) return { firstName: '', lastName: parts[0] ?? '' }
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts.at(-1)! }
}
