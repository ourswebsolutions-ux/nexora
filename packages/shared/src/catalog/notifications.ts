import type { OwnerEvent } from '../schemas/notifications'

export const OWNER_EVENTS: { key: OwnerEvent; title: string; description: string; defaultOn: boolean }[] = [
  { key: 'new_order', title: 'New order', description: 'Every new Shopify order.', defaultOn: false },
  { key: 'payment_received', title: 'Payment received', description: 'Shopify marked an order as paid.', defaultOn: false },
  { key: 'order_cancelled', title: 'Order cancelled', description: 'An order was cancelled, or a customer asked to cancel.', defaultOn: true },
  { key: 'order_confirmed', title: 'Order confirmed', description: 'A customer confirmed their order.', defaultOn: false },
  { key: 'suspicious_order', title: 'Suspicious or duplicate order', description: 'An order that needs a look before shipping.', defaultOn: true },
  { key: 'confirmation_failed', title: 'Confirmation not delivered', description: 'A confirmation message could not be sent.', defaultOn: true },
  { key: 'new_inquiry', title: 'Customer needs you', description: 'A conversation was handed to you by the AI.', defaultOn: true },
  { key: 'spend_alert', title: 'Ad spending alert', description: 'Spend is close to your limit.', defaultOn: true },
  { key: 'poor_campaign', title: 'Ad performing poorly', description: 'A campaign is spending without sales.', defaultOn: true },
  { key: 'low_inventory', title: 'Low stock', description: 'A product is about to sell out.', defaultOn: true },
  { key: 'daily_summary', title: 'Daily summary', description: 'Yesterday’s results, once a day.', defaultOn: true },
  { key: 'automation_error', title: 'An automation keeps failing', description: 'The same automation failed several times in a day.', defaultOn: true },
  { key: 'integration_problem', title: 'A connection stopped working', description: 'Shopify, Meta or another connection reports a problem.', defaultOn: true },
  { key: 'workflow_alert', title: 'Your workflows', description: 'Notifications from workflows you built.', defaultOn: true }
]
