import type { IntegrationKind } from '../schemas/integrations'
import type { OwnerEvent } from '../schemas/notifications'

export type AutomationGroup = 'orders' | 'ads' | 'messaging' | 'business'

export type ConfigField =
  | { key: string; label: string; type: 'number'; default: number; min: number; max: number; unit: string }
  | { key: string; label: string; type: 'select'; default: string; options: { value: string; label: string }[] }
  /** Which WhatsApp connection sends this automation's messages. */
  | { key: 'provider'; label: string; type: 'whatsapp_provider'; default: 'default' }

export interface AutomationDefinition {
  key: string
  group: AutomationGroup
  title: string
  description: string
  defaultEnabled: boolean
  /** Every inner list must have at least one connected integration ("any of"). */
  requires: IntegrationKind[][]
  config: ConfigField[]
  /** Owner notification this automation can raise, if any. */
  raises?: OwnerEvent[]
  /**
   * On until the owner switches it off. Only for automations that never contact customers or spend
   * money: importing orders, and telling the owner about problems. Everything else starts off.
   */
  startsOn?: boolean
}

const WHATSAPP: IntegrationKind[] = ['wa_baileys', 'wa_cloud']
const AI: IntegrationKind[] = ['openai', 'gemini', 'claude']
const providerField: ConfigField = { key: 'provider', label: 'Send with', type: 'whatsapp_provider', default: 'default' }

const onCancelField: ConfigField = {
  key: 'onCancel',
  label: 'When a customer replies “cancel”',
  type: 'select',
  default: 'notify',
  options: [
    { value: 'notify', label: 'Tell me; I cancel it myself' },
    { value: 'cancel', label: 'Cancel it in Shopify (no refund)' }
  ]
}

/**
 * Every optional automation in the product. The Automations screen is generated from this list and
 * the worker registers one handler per key (Phase 4); a test asserts the two stay in sync, so no
 * switch can exist without a handler.
 *
 * Order-related WhatsApp messages (confirmation, COD check, reminders, delivery updates) appear
 * once, under "Orders", with a "Send with" choice — not a second time under WhatsApp — so one switch
 * controls one behaviour.
 */
export const AUTOMATIONS: AutomationDefinition[] = [
  // ------------------------------------------------------------------ Orders
  {
    key: 'orders.sync',
    group: 'orders',
    title: 'Bring in new orders',
    description: 'New and updated Shopify orders appear in NEXORA automatically. Also tells you about new, paid and cancelled orders if you choose those in Notifications.',
    defaultEnabled: true,
    startsOn: true,
    requires: [['shopify']],
    config: [],
    raises: ['new_order', 'payment_received', 'order_cancelled']
  },
  {
    key: 'orders.confirmation',
    group: 'orders',
    title: 'Ask customers to confirm new orders',
    description: 'Sends a WhatsApp message after each order with Confirm, Change address and Cancel options.',
    defaultEnabled: true,
    requires: [['shopify'], WHATSAPP],
    config: [
      { key: 'delayMinutes', label: 'Wait before sending', type: 'number', default: 5, min: 0, max: 240, unit: 'minutes' },
      providerField,
      onCancelField
    ],
    raises: ['order_confirmed', 'confirmation_failed', 'order_cancelled']
  },
  {
    key: 'orders.cod_verification',
    group: 'orders',
    title: 'Double-check cash-on-delivery orders',
    description: 'COD customers must confirm before the order is marked ready to ship.',
    defaultEnabled: true,
    requires: [['shopify'], WHATSAPP],
    config: [providerField, onCancelField]
  },
  {
    key: 'orders.address_correction',
    group: 'orders',
    title: 'Let customers fix their address',
    description: 'When a customer answers “Change address”, NEXORA asks for the new one, checks it and updates the Shopify order. Anything unclear comes to you.',
    defaultEnabled: true,
    requires: [['shopify'], WHATSAPP, AI],
    config: []
  },
  {
    key: 'orders.reminders',
    group: 'orders',
    title: 'Remind customers who have not confirmed',
    description: 'Sends a polite reminder, then marks the order “No response” if there is still no answer.',
    defaultEnabled: true,
    requires: [['shopify'], WHATSAPP],
    config: [
      { key: 'afterHours', label: 'Remind after', type: 'number', default: 6, min: 1, max: 72, unit: 'hours' },
      { key: 'maxReminders', label: 'Reminders at most', type: 'number', default: 2, min: 1, max: 3, unit: 'times' },
      providerField
    ]
  },
  {
    key: 'orders.delivery_updates',
    group: 'orders',
    title: 'Send shipping and delivery updates',
    description: 'Tells customers when their order ships, with the tracking link, and when it is delivered.',
    defaultEnabled: true,
    requires: [['shopify'], WHATSAPP],
    config: [providerField]
  },
  {
    key: 'orders.risk_check',
    group: 'orders',
    title: 'Flag duplicate and suspicious orders',
    description: 'Marks repeat orders from the same customer and unusual orders so you can review them.',
    defaultEnabled: true,
    requires: [['shopify']],
    config: [],
    raises: ['suspicious_order']
  },
  // --------------------------------------------------------------------- Ads
  {
    key: 'ads.copy',
    group: 'ads',
    title: 'Write ad text with AI',
    description: 'Suggests ad text, headlines and descriptions when you create an ad.',
    defaultEnabled: true,
    // Only suggests, and only when the owner presses the button.
    startsOn: true,
    requires: [['meta_ads'], AI],
    config: []
  },
  {
    key: 'ads.audiences',
    group: 'ads',
    title: 'Suggest audiences',
    description: 'Recommends ages, interests and locations based on your product and past results.',
    defaultEnabled: true,
    // Only suggests, and only when the owner presses the button.
    startsOn: true,
    requires: [['meta_ads'], AI],
    config: []
  },
  {
    key: 'ads.auto_publish',
    group: 'ads',
    title: 'Publish suggested ads without asking',
    description: 'For ads NEXORA prepares for you: when off, they wait for your approval. Ads you publish yourself go out straight away. Spending limits always apply.',
    defaultEnabled: false,
    requires: [['meta_ads']],
    config: []
  },
  {
    key: 'ads.recommendations',
    group: 'ads',
    title: 'Find ways to improve ads',
    description: 'Looks at each campaign when results arrive from Meta and suggests pausing it or changing its budget. You approve each change.',
    defaultEnabled: true,
    requires: [['meta_ads']],
    config: [],
    raises: ['poor_campaign']
  },
  {
    key: 'ads.auto_pause',
    group: 'ads',
    title: 'Pause ads that waste money',
    description: 'Pauses a campaign that spent this much in 7 days without a sale. With spending limits on “Ask me first”, it suggests the pause instead.',
    defaultEnabled: false,
    requires: [['meta_ads']],
    config: [{ key: 'spendWithoutSale', label: 'Pause after spending', type: 'number', default: 30, min: 5, max: 1000, unit: 'currency' }]
  },
  {
    key: 'ads.auto_budget',
    group: 'ads',
    title: 'Adjust budgets automatically',
    description: 'Once a day: a little more for campaigns that sell well, less for those that don’t, within your spending limits. With “Ask me first”, these are suggestions.',
    defaultEnabled: false,
    requires: [['meta_ads']],
    config: []
  },
  {
    key: 'ads.report',
    group: 'ads',
    title: 'Daily ad results',
    description: 'A short summary of spend, sales and return on ad spend each morning.',
    defaultEnabled: true,
    requires: [['meta_ads']],
    config: []
  },
  // --------------------------------------------------------------- Messaging
  {
    key: 'messaging.whatsapp_ai',
    group: 'messaging',
    title: 'Answer WhatsApp questions with AI',
    description: 'Replies to product, price, delivery and order questions using your real store data. Choose how it behaves in Customer support.',
    defaultEnabled: true,
    requires: [WHATSAPP, AI],
    config: [providerField],
    raises: ['new_inquiry']
  },
  {
    key: 'messaging.whatsapp_away',
    group: 'messaging',
    title: 'WhatsApp away message',
    description: 'Sends a short greeting when a new customer writes and AI replies are off.',
    defaultEnabled: false,
    requires: [WHATSAPP],
    config: [providerField]
  },
  {
    key: 'messaging.messenger_ai',
    group: 'messaging',
    title: 'Answer Messenger messages with AI',
    description: 'Replies to messages sent to your Facebook Page.',
    defaultEnabled: true,
    requires: [['messenger'], AI],
    config: [],
    raises: ['new_inquiry']
  },
  {
    key: 'messaging.instagram_ai',
    group: 'messaging',
    title: 'Answer Instagram messages with AI',
    description: 'Replies to direct messages sent to your Instagram account.',
    defaultEnabled: true,
    requires: [['instagram'], AI],
    config: [],
    raises: ['new_inquiry']
  },
  // ---------------------------------------------------------------- Business
  {
    key: 'business.daily_report',
    group: 'business',
    title: 'Daily business summary',
    description: 'Orders, sales and ad results from yesterday.',
    defaultEnabled: true,
    requires: [],
    config: [],
    raises: ['daily_summary']
  },
  {
    key: 'business.weekly_report',
    group: 'business',
    title: 'Weekly report',
    description: 'A weekly overview every Monday morning.',
    defaultEnabled: false,
    requires: [],
    config: []
  },
  {
    key: 'business.monthly_report',
    group: 'business',
    title: 'Monthly report',
    description: 'Saves a full report about the past month on the 1st, and tells you when it is ready.',
    defaultEnabled: false,
    requires: [],
    config: []
  },
  {
    key: 'business.inventory_alerts',
    group: 'business',
    title: 'Low stock alerts',
    description: 'Warns you before a product sells out.',
    defaultEnabled: true,
    requires: [['shopify']],
    config: [{ key: 'threshold', label: 'Warn at', type: 'number', default: 5, min: 1, max: 500, unit: 'units left' }],
    raises: ['low_inventory']
  },
  {
    key: 'business.spend_alerts',
    group: 'business',
    title: 'Ad spending alerts',
    description: 'Warns you when ad spend gets close to your daily or monthly limit.',
    defaultEnabled: true,
    requires: [['meta_ads']],
    config: [{ key: 'atPercent', label: 'Warn at', type: 'number', default: 80, min: 50, max: 100, unit: '% of limit' }],
    raises: ['spend_alert']
  },
  {
    key: 'business.system_alerts',
    group: 'business',
    title: 'Important problems',
    description: 'Tells you when a connection stops working or an automation keeps failing.',
    defaultEnabled: true,
    startsOn: true,
    requires: [],
    config: [],
    raises: ['automation_error', 'integration_problem']
  }
]

export const AUTOMATION_GROUPS: { id: AutomationGroup; title: string; description: string }[] = [
  { id: 'orders', title: 'Orders & delivery', description: 'Confirm orders and keep customers updated.' },
  { id: 'ads', title: 'Advertising', description: 'Create and improve Facebook and Instagram ads.' },
  { id: 'messaging', title: 'Customer messages', description: 'Reply to customers on WhatsApp, Messenger and Instagram.' },
  { id: 'business', title: 'Reports & alerts', description: 'Stay informed without checking the dashboard.' }
]

export const automationDef = (key: string): AutomationDefinition | undefined => AUTOMATIONS.find((a) => a.key === key)

/** Integrations still needed before an automation can run (one entry per unmet "any of" group). */
export function missingRequirements(def: AutomationDefinition, connected: ReadonlySet<IntegrationKind>): IntegrationKind[][] {
  return def.requires.filter((anyOf) => !anyOf.some((k) => connected.has(k)))
}
