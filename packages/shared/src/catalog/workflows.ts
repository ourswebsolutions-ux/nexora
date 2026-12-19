import type { IntegrationKind } from '../schemas/integrations'
import { integrationDef } from './integrations'
import type { ActionType, ConditionOp, TriggerType, WorkflowInput } from '../schemas/workflows'

export type FieldType = 'number' | 'money' | 'text' | 'boolean' | 'choice'

export interface TriggerField {
  key: string
  label: string
  type: FieldType
  options?: { value: string; label: string }[]
}

export interface TriggerDefinition {
  type: TriggerType
  group: 'orders' | 'stock' | 'messages' | 'ads' | 'system' | 'schedule'
  label: string
  description: string
  /** Each inner list needs one connected integration ("any of"). */
  requires: IntegrationKind[][]
  fields: TriggerField[]
  variables: { key: string; label: string }[]
  actions: ActionType[]
}

const BUSINESS_HOURS: TriggerField = { key: 'time.business_hours', label: 'It is within business hours', type: 'boolean' }

const ORDER_FIELDS: TriggerField[] = [
  { key: 'order.total', label: 'Order total', type: 'money' },
  { key: 'order.payment', label: 'Payment', type: 'choice', options: [{ value: 'cod', label: 'Cash on delivery' }, { value: 'paid', label: 'Paid online' }] },
  { key: 'order.items', label: 'Number of items', type: 'number' },
  { key: 'order.country', label: 'Shipping country (code)', type: 'text' },
  { key: 'order.is_test', label: 'It is a test order', type: 'boolean' },
  { key: 'order.has_phone', label: 'Customer gave a phone number', type: 'boolean' },
  { key: 'customer.orders', label: 'Customer’s earlier orders', type: 'number' },
  BUSINESS_HOURS
]

const ORDER_VARS = [
  { key: 'customer_name', label: 'Customer name' },
  { key: 'customer_first_name', label: 'First name' },
  { key: 'order_number', label: 'Order number' },
  { key: 'order_total', label: 'Order total' },
  { key: 'store_name', label: 'Store name' }
]
const TRACKING_VARS = [
  { key: 'tracking_url', label: 'Tracking link' },
  { key: 'tracking_number', label: 'Tracking number' },
  { key: 'carrier', label: 'Carrier' }
]
const ORDER_ACTIONS: ActionType[] = ['notify_owner', 'message_customer', 'flag_order']

export const TRIGGERS: TriggerDefinition[] = [
  { type: 'order.created', group: 'orders', label: 'A new order arrives', description: 'A Shopify order placed in the last 24 hours.', requires: [['shopify']], fields: ORDER_FIELDS, variables: ORDER_VARS, actions: ORDER_ACTIONS },
  { type: 'order.paid', group: 'orders', label: 'An order is paid', description: 'Shopify marks the order as paid.', requires: [['shopify']], fields: ORDER_FIELDS, variables: ORDER_VARS, actions: ORDER_ACTIONS },
  { type: 'order.cancelled', group: 'orders', label: 'An order is cancelled', description: 'The order is cancelled in Shopify.', requires: [['shopify']], fields: ORDER_FIELDS, variables: ORDER_VARS, actions: ORDER_ACTIONS },
  { type: 'order.shipped', group: 'orders', label: 'An order ships', description: 'Shopify reports the order as shipped.', requires: [['shopify']], fields: [...ORDER_FIELDS, { key: 'order.carrier', label: 'Carrier', type: 'text' }], variables: [...ORDER_VARS, ...TRACKING_VARS], actions: ORDER_ACTIONS },
  { type: 'order.delivered', group: 'orders', label: 'An order is delivered', description: 'The carrier reports the order as delivered.', requires: [['shopify']], fields: ORDER_FIELDS, variables: [...ORDER_VARS, ...TRACKING_VARS], actions: ORDER_ACTIONS },
  {
    type: 'stock.low',
    group: 'stock',
    label: 'Stock goes down',
    description: 'A product’s stock drops (checked when Shopify reports a change).',
    requires: [['shopify']],
    fields: [
      { key: 'stock.available', label: 'Units left', type: 'number' },
      { key: 'product.title', label: 'Product name', type: 'text' },
      BUSINESS_HOURS
    ],
    variables: [
      { key: 'product', label: 'Product' },
      { key: 'available', label: 'Units left' }
    ],
    actions: ['notify_owner']
  },
  {
    type: 'message.received',
    group: 'messages',
    label: 'A customer sends a message',
    description: 'A message arrives on WhatsApp, Messenger or Instagram.',
    requires: [['wa_baileys', 'wa_cloud', 'messenger', 'instagram']],
    fields: [
      { key: 'message.channel', label: 'Channel', type: 'choice', options: [{ value: 'whatsapp', label: 'WhatsApp' }, { value: 'messenger', label: 'Messenger' }, { value: 'instagram', label: 'Instagram' }] },
      { key: 'message.text', label: 'Message text', type: 'text' },
      { key: 'message.first', label: 'It is the customer’s first message', type: 'boolean' },
      BUSINESS_HOURS
    ],
    variables: [{ key: 'customer_name', label: 'Customer name' }, { key: 'store_name', label: 'Store name' }],
    actions: ['reply', 'notify_owner']
  },
  {
    type: 'campaign.results',
    group: 'ads',
    label: 'Ad results are updated',
    description: 'Checked for each active campaign when results come in from Meta, at most once a day per campaign.',
    requires: [['meta_ads']],
    fields: [
      { key: 'campaign.spend_today', label: 'Spent today', type: 'money' },
      { key: 'campaign.spend_7d', label: 'Spent in the last 7 days', type: 'money' },
      { key: 'campaign.purchases_7d', label: 'Sales in the last 7 days', type: 'number' },
      { key: 'campaign.roas_7d', label: 'Return on ad spend, 7 days', type: 'number' },
      { key: 'campaign.ctr_7d', label: 'Click rate (%), 7 days', type: 'number' },
      { key: 'campaign.name', label: 'Campaign name', type: 'text' }
    ],
    variables: [
      { key: 'campaign', label: 'Campaign' },
      { key: 'spend_today', label: 'Spent today' },
      { key: 'spend_7d', label: 'Spent in 7 days' },
      { key: 'purchases_7d', label: 'Sales in 7 days' },
      { key: 'roas_7d', label: 'Return on ad spend' }
    ],
    actions: ['notify_owner', 'suggest_pause']
  },
  {
    type: 'integration.problem',
    group: 'system',
    label: 'A connection stops working',
    description: 'An integration reports a problem (at most once a day per integration).',
    requires: [],
    fields: [{ key: 'integration.name', label: 'Integration', type: 'text' }],
    variables: [
      { key: 'integration', label: 'Integration' },
      { key: 'problem', label: 'Problem' }
    ],
    actions: ['notify_owner']
  },
  {
    type: 'schedule.daily',
    group: 'schedule',
    label: 'Every day',
    description: 'At a time you choose, in your business time zone.',
    requires: [],
    fields: [],
    variables: [
      { key: 'orders_yesterday', label: 'Orders yesterday' },
      { key: 'revenue_yesterday', label: 'Sales yesterday' },
      { key: 'ad_spend_yesterday', label: 'Ad spend yesterday' },
      { key: 'pending_orders', label: 'Orders waiting for confirmation' }
    ],
    actions: ['notify_owner']
  },
  {
    type: 'schedule.weekly',
    group: 'schedule',
    label: 'Every week',
    description: 'On a day and time you choose, in your business time zone.',
    requires: [],
    fields: [],
    variables: [
      { key: 'orders_last_week', label: 'Orders last week' },
      { key: 'revenue_last_week', label: 'Sales last week' },
      { key: 'ad_spend_last_week', label: 'Ad spend last week' },
      { key: 'pending_orders', label: 'Orders waiting for confirmation' }
    ],
    actions: ['notify_owner']
  }
]

export const ACTIONS: { type: ActionType; label: string; description: string; channel: 'owner' | 'whatsapp' | 'same' | null; needsMessage: boolean; requires: IntegrationKind[][] }[] = [
  { type: 'notify_owner', label: 'Notify me', description: 'In NEXORA, and on WhatsApp if you switched that on in Notifications.', channel: 'owner', needsMessage: true, requires: [] },
  { type: 'message_customer', label: 'Send the customer a WhatsApp message', description: 'Only to the customer of this order, never to a list.', channel: 'whatsapp', needsMessage: true, requires: [['wa_baileys', 'wa_cloud']] },
  { type: 'reply', label: 'Reply to the customer', description: 'On the same channel, within the platform’s reply window.', channel: 'same', needsMessage: true, requires: [] },
  { type: 'flag_order', label: 'Flag the order for review', description: 'Marks it so it shows under “Needs a look” in Orders.', channel: null, needsMessage: false, requires: [] },
  { type: 'suggest_pause', label: 'Suggest pausing the campaign', description: 'Adds a suggestion on the Ads page. Nothing changes until you approve it.', channel: null, needsMessage: false, requires: [] }
]

export const OPS_FOR: Record<FieldType, { op: ConditionOp; label: string }[]> = {
  number: [
    { op: 'gte', label: 'is at least' },
    { op: 'lte', label: 'is at most' },
    { op: 'gt', label: 'is more than' },
    { op: 'lt', label: 'is less than' },
    { op: 'eq', label: 'is' }
  ],
  money: [
    { op: 'gte', label: 'is at least' },
    { op: 'lte', label: 'is at most' },
    { op: 'gt', label: 'is more than' },
    { op: 'lt', label: 'is less than' }
  ],
  text: [
    { op: 'contains', label: 'contains' },
    { op: 'not_contains', label: 'does not contain' },
    { op: 'eq', label: 'is' },
    { op: 'neq', label: 'is not' }
  ],
  boolean: [
    { op: 'is_true', label: 'yes' },
    { op: 'is_false', label: 'no' }
  ],
  choice: [
    { op: 'eq', label: 'is' },
    { op: 'neq', label: 'is not' }
  ]
}

export const triggerDef = (t: TriggerType): TriggerDefinition => TRIGGERS.find((x) => x.type === t)!

const CHANNEL_KINDS: Record<string, IntegrationKind[]> = { whatsapp: ['wa_baileys', 'wa_cloud'], messenger: ['messenger'], instagram: ['instagram'] }

/**
 * Connections a workflow still needs, one entry per unmet "any of" group. Narrowed to what it
 * really uses: one for Instagram messages needs Instagram, and a step set to a specific WhatsApp
 * connection needs that one.
 */
export function workflowMissing(w: Pick<WorkflowInput, 'trigger' | 'conditions' | 'steps'>, connected: ReadonlySet<IntegrationKind>): IntegrationKind[][] {
  const channel = w.trigger === 'message.received' ? w.conditions.find((c) => c.field === 'message.channel' && c.op === 'eq') : undefined
  const groups = [
    ...((channel && CHANNEL_KINDS[String(channel.value)] && [CHANNEL_KINDS[String(channel.value)]!]) || triggerDef(w.trigger).requires),
    ...w.steps.flatMap((s) => (s.action === 'message_customer' && s.provider !== 'default' ? [[s.provider as IntegrationKind]] : (ACTIONS.find((a) => a.type === s.action)?.requires ?? [])))
  ]
  const seen = new Set<string>()
  return groups.filter((g) => {
    const id = g.join()
    if (seen.has(id) || g.some((k) => connected.has(k))) return false
    seen.add(id)
    return true
  })
}

/** The same as plain names, e.g. ["Shopify", "WhatsApp (linked phone) or WhatsApp Business Platform"]. */
export const workflowNeeds = (w: Pick<WorkflowInput, 'trigger' | 'conditions' | 'steps'>, connected: ReadonlySet<IntegrationKind>): string[] =>
  workflowMissing(w, connected).map((g) => g.map((k) => integrationDef(k).name).join(' or '))

/**
 * Checks a workflow against its trigger: fields, operators, actions and message variables must all
 * belong to it. Returns field-keyed messages (empty when valid). Used by the server and the builder.
 */
export function validateWorkflow(w: WorkflowInput): Record<string, string> {
  const errors: Record<string, string> = {}
  const def = triggerDef(w.trigger)
  const fields = new Map(def.fields.map((f) => [f.key, f]))
  w.conditions.forEach((c, i) => {
    const f = fields.get(c.field)
    if (!f) return void (errors[`conditions.${i}`] = 'This condition doesn’t apply to the chosen trigger')
    if (!OPS_FOR[f.type].some((o) => o.op === c.op)) return void (errors[`conditions.${i}`] = 'Choose a comparison from the list')
    if (f.type === 'number' || f.type === 'money') {
      if (typeof c.value !== 'number' || !Number.isFinite(c.value)) errors[`conditions.${i}`] = 'Enter a number'
    } else if (f.type === 'text') {
      if (typeof c.value !== 'string' || !c.value.trim()) errors[`conditions.${i}`] = 'Enter a value'
    } else if (f.type === 'choice') {
      if (!f.options?.some((o) => o.value === c.value)) errors[`conditions.${i}`] = 'Choose a value'
    }
  })
  const vars = new Set(def.variables.map((v) => v.key))
  w.steps.forEach((s, i) => {
    const a = ACTIONS.find((x) => x.type === s.action)!
    if (!def.actions.includes(s.action)) return void (errors[`steps.${i}`] = `“${a.label}” isn’t possible for this trigger`)
    if (a.needsMessage && !s.message.trim()) return void (errors[`steps.${i}`] = 'Write the message')
    for (const m of s.message.matchAll(/\{\{\s*([a-z_0-9]+)\s*\}\}/g)) {
      if (!vars.has(m[1]!)) return void (errors[`steps.${i}`] = `{{${m[1]}}} isn’t available for this trigger`)
    }
  })
  const total = w.steps.reduce((n, s) => n + s.waitMinutes, 0)
  if (total > 43_200) errors.steps = 'All waits together can be up to 30 days'
  return errors
}

/** Ready-made workflows: the owner picks one, adjusts the text and switches it on. */
export const WORKFLOW_TEMPLATES: (WorkflowInput & { key: string; description: string })[] = [
  {
    key: 'payment_thanks',
    name: 'Thank customers when payment arrives',
    description: 'A WhatsApp message as soon as Shopify marks an order paid.',
    templateKey: 'payment_thanks',
    trigger: 'order.paid',
    conditions: [{ field: 'order.has_phone', op: 'is_true', value: null }],
    steps: [{ action: 'message_customer', waitMinutes: 0, provider: 'default', recheck: true, message: 'Hi {{customer_first_name}}, we’ve received your payment for order {{order_number}} ({{order_total}}). Thank you! We’ll let you know when it ships. – {{store_name}}' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'cancel_notice',
    name: 'Tell customers when an order is cancelled',
    description: 'Confirms the cancellation to the customer on WhatsApp.',
    templateKey: 'cancel_notice',
    trigger: 'order.cancelled',
    conditions: [{ field: 'order.has_phone', op: 'is_true', value: null }],
    steps: [{ action: 'message_customer', waitMinutes: 0, provider: 'default', recheck: true, message: 'Hi {{customer_first_name}}, your order {{order_number}} has been cancelled. If this is unexpected, just reply to this message. – {{store_name}}' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: true }
  },
  {
    key: 'delivery_follow_up',
    name: 'Follow up after delivery',
    description: 'Asks how the order went, 3 days after delivery, during business hours.',
    templateKey: 'delivery_follow_up',
    trigger: 'order.delivered',
    conditions: [{ field: 'order.has_phone', op: 'is_true', value: null }],
    steps: [{ action: 'message_customer', waitMinutes: 4320, provider: 'default', recheck: true, message: 'Hi {{customer_first_name}}, how are you finding your order {{order_number}}? We’d love to hear from you. – {{store_name}}' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: true }
  },
  {
    key: 'big_order_alert',
    name: 'Tell me about big orders',
    description: 'A notification for orders above an amount you choose.',
    templateKey: 'big_order_alert',
    trigger: 'order.created',
    conditions: [{ field: 'order.total', op: 'gte', value: 200 }],
    steps: [{ action: 'notify_owner', waitMinutes: 0, provider: 'default', recheck: true, message: 'Big order {{order_number}} from {{customer_name}}: {{order_total}}.' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'messenger_first_reply',
    name: 'Answer the first Messenger message',
    description: 'A friendly first response when someone writes to your Page for the first time.',
    templateKey: 'messenger_first_reply',
    trigger: 'message.received',
    conditions: [
      { field: 'message.channel', op: 'eq', value: 'messenger' },
      { field: 'message.first', op: 'is_true', value: null }
    ],
    steps: [{ action: 'reply', waitMinutes: 0, provider: 'default', recheck: true, message: 'Hi {{customer_name}}, thanks for your message! We’ll get back to you shortly. – {{store_name}}' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'after_hours_reply',
    name: 'Reply outside business hours',
    description: 'Lets customers know when you’ll answer, on any channel.',
    templateKey: 'after_hours_reply',
    trigger: 'message.received',
    conditions: [{ field: 'time.business_hours', op: 'is_false', value: null }],
    steps: [{ action: 'reply', waitMinutes: 0, provider: 'default', recheck: true, message: 'Thanks for your message! We’re closed right now and will reply as soon as we open. – {{store_name}}' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'keyword_price',
    name: 'Answer “price” questions on Instagram',
    description: 'A reply when an Instagram message mentions the price.',
    templateKey: 'keyword_price',
    trigger: 'message.received',
    conditions: [
      { field: 'message.channel', op: 'eq', value: 'instagram' },
      { field: 'message.text', op: 'contains', value: 'price' }
    ],
    steps: [{ action: 'reply', waitMinutes: 0, provider: 'default', recheck: true, message: 'Hi {{customer_name}}! You’ll find all prices in our shop. Tell us which product you mean and we’ll help.' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'ads_no_sales',
    name: 'Catch campaigns spending without sales',
    description: 'Suggests pausing a campaign that spent this much in 7 days without a sale.',
    templateKey: 'ads_no_sales',
    trigger: 'campaign.results',
    conditions: [
      { field: 'campaign.spend_7d', op: 'gte', value: 50 },
      { field: 'campaign.purchases_7d', op: 'eq', value: 0 }
    ],
    steps: [
      { action: 'suggest_pause', waitMinutes: 0, provider: 'default', recheck: true, message: '' },
      { action: 'notify_owner', waitMinutes: 0, provider: 'default', recheck: true, message: '{{campaign}} spent {{spend_7d}} in 7 days without a sale. A pause is suggested on the Ads page.' }
    ],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'ads_spend_today',
    name: 'Warn me about high daily ad spend',
    description: 'A notification when one campaign spends more than you expect in a day.',
    templateKey: 'ads_spend_today',
    trigger: 'campaign.results',
    conditions: [{ field: 'campaign.spend_today', op: 'gte', value: 100 }],
    steps: [{ action: 'notify_owner', waitMinutes: 0, provider: 'default', recheck: true, message: '{{campaign}} has spent {{spend_today}} today.' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'stock_almost_gone',
    name: 'Tell me when a product is almost sold out',
    description: 'A notification when stock drops to a number you choose.',
    templateKey: 'stock_almost_gone',
    trigger: 'stock.low',
    conditions: [{ field: 'stock.available', op: 'lte', value: 3 }],
    steps: [{ action: 'notify_owner', waitMinutes: 0, provider: 'default', recheck: true, message: 'Only {{available}} left of {{product}}.' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  },
  {
    key: 'morning_pending',
    name: 'Morning reminder of unconfirmed orders',
    description: 'Every morning: how many orders still wait for the customer’s confirmation.',
    templateKey: 'morning_pending',
    trigger: 'schedule.daily',
    conditions: [],
    steps: [{ action: 'notify_owner', waitMinutes: 0, provider: 'default', recheck: true, message: '{{pending_orders}} orders are waiting for confirmation. Yesterday: {{orders_yesterday}} orders, {{revenue_yesterday}} in sales.' }],
    schedule: { at: '09:00', weekday: 1, businessHoursOnly: false }
  }
]
