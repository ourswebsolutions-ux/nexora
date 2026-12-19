import { z } from 'zod'
import { Id, PageInput, Timestamp } from './common'

export const ConfirmationStatus = z.enum(['pending', 'awaiting_reply', 'confirmed', 'cancelled', 'no_response'])
export type ConfirmationStatus = z.infer<typeof ConfirmationStatus>

export const FulfillmentStatus = z.enum(['unfulfilled', 'fulfilled', 'in_transit', 'delivered', 'returned'])
export type FulfillmentStatus = z.infer<typeof FulfillmentStatus>

export const RiskLevel = z.enum(['low', 'medium', 'high'])
export type RiskLevel = z.infer<typeof RiskLevel>

export const OrderFlag = z.enum(['duplicate', 'suspicious', 'address_changed', 'first_order'])
export type OrderFlag = z.infer<typeof OrderFlag>

export const Address = z.object({
  name: z.string().trim().min(1, 'Enter a name'),
  address1: z.string().trim().min(1, 'Enter the street address'),
  address2: z.string().trim(),
  city: z.string().trim().min(1, 'Enter the city'),
  province: z.string().trim(),
  zip: z.string().trim(),
  country: z.string().trim().min(2, 'Enter the country'),
  phone: z.string().trim()
})
export type Address = z.infer<typeof Address>

/** An address as Shopify has it: any part may be empty (e.g. digital orders have no shipping address). */
export const StoredAddress = z.object({
  name: z.string(),
  address1: z.string(),
  address2: z.string(),
  city: z.string(),
  province: z.string(),
  zip: z.string(),
  country: z.string(),
  phone: z.string()
})

export const OrderListItem = z.object({
  id: Id,
  number: z.string(),
  createdAt: Timestamp,
  customer: z.object({ name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }),
  total: z.number(),
  itemsCount: z.number().int(),
  paymentMethod: z.enum(['cod', 'prepaid']),
  confirmation: ConfirmationStatus,
  fulfillment: FulfillmentStatus,
  risk: RiskLevel,
  flags: z.array(OrderFlag)
})
export type OrderListItem = z.infer<typeof OrderListItem>

export const OrderTimelineEntry = z.object({
  at: Timestamp,
  kind: z.enum(['created', 'message', 'reply', 'status', 'note', 'fulfillment', 'error']),
  text: z.string()
})
export type OrderTimelineEntry = z.infer<typeof OrderTimelineEntry>

export const Order = OrderListItem.extend({
  items: z.array(
    z.object({ title: z.string(), variant: z.string().nullable(), quantity: z.number().int(), price: z.number() })
  ),
  subtotal: z.number(),
  shipping: z.number(),
  shippingAddress: StoredAddress,
  tracking: z
    .object({ company: z.string(), number: z.string(), url: z.string().nullable(), status: z.string() })
    .nullable(),
  timeline: z.array(OrderTimelineEntry),
  conversationId: z.string().nullable()
})
export type Order = z.infer<typeof Order>

export const OrderStatusFilter = z.union([ConfirmationStatus, z.literal('all'), z.literal('flagged')])
export type OrderStatusFilter = z.infer<typeof OrderStatusFilter>

export const OrdersQuery = PageInput.extend({
  status: OrderStatusFilter.default('all'),
  search: z.string().trim().max(100).default('')
})
export type OrdersQuery = z.infer<typeof OrdersQuery>

export const OrderCounts = z.record(OrderStatusFilter, z.number().int())
export type OrderCounts = z.infer<typeof OrderCounts>

export const CancelOrderInput = z.object({ id: Id, reason: z.string().trim().max(300) })
export const UpdateAddressInput = z.object({ id: Id, address: Address })
