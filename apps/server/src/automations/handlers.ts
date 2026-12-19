import type { OwnerEvent } from '@nexora/shared'
import type { OrderReply } from './order-replies'
import type { CatalogHandler, PlanContext, PlannedRun, PlannedStep } from './types'

/**
 * What each built-in automation (catalog/automations.ts) does. A test asserts every catalog key has
 * a handler here, so no switch exists without behaviour behind it.
 *
 * `plan` decides from fresh facts; it returns nothing when the event doesn't concern the automation
 * (so history isn't filled with non-events), and a `skip` when the owner would expect it to act but
 * it can't (e.g. no phone number), so they can see why.
 */

const f = (c: PlanContext, k: string) => c.facts[k] ?? null
const num = (c: PlanContext, k: string) => {
  const v = f(c, k)
  return typeof v === 'number' ? v : null
}
const subject = (c: PlanContext) => c.event.subjectId ?? 'none'
/** The business's own calendar day: "once a day" follows the owner's time zone. */
const day = (c: PlanContext) => String(f(c, 'today') ?? c.event.occurredAt.toISOString().slice(0, 10))

function notify(event: OwnerEvent, title: string, template: string, extra: Partial<PlannedStep['params']> = {}): PlannedStep {
  return { action: 'notify_owner', waitMinutes: 0, params: { event, title, template, ...extra } }
}

/** Orders a confirmation can be asked for: real, open, not already answered. */
function confirmable(c: PlanContext): string | null | false {
  if (f(c, 'order.cancelled') === true) return false
  if (f(c, 'order.confirmation') !== 'pending') return false
  if (f(c, 'order.is_test') === true) return 'Test order: no message sent.'
  if (f(c, 'order.has_phone') !== true) return 'The order has no phone number, so the customer can’t be asked to confirm.'
  return null
}

const ORDER_ALERTS: Record<string, { event: OwnerEvent; title: string; template: string }> = {
  'order.created': { event: 'new_order', title: 'New order', template: 'Order {{order_number}} from {{customer_name}}: {{order_total}}.' },
  'order.paid': { event: 'payment_received', title: 'Payment received', template: 'Order {{order_number}} ({{order_total}}) is paid.' },
  'order.cancelled': { event: 'order_cancelled', title: 'Order cancelled', template: 'Order {{order_number}} from {{customer_name}} was cancelled in Shopify.' }
}

export const HANDLERS: Record<string, CatalogHandler> = {
  /* ------------------------------------------------------------------ orders */
  'orders.sync': {
    // Importing itself happens in the Shopify sync (which checks this switch); here: the alerts.
    on: ['order.created', 'order.paid', 'order.cancelled'],
    plan(c) {
      const a = ORDER_ALERTS[c.event.type]!
      if (!c.owner.events[a.event]) return []
      return [{ runKey: c.event.dedupeKey, summary: a.title, steps: [notify(a.event, a.title, a.template, { dedupeKey: c.event.dedupeKey })] }]
    }
  },
  'orders.confirmation': {
    on: ['order.created', 'message.received'],
    plan(c) {
      if (c.event.type === 'message.received') return f(c, 'order.payment') === 'cod' && c.isOn('orders.cod_verification') ? [] : customerAnswer(c)
      if (f(c, 'order.payment') === 'cod' && c.isOn('orders.cod_verification')) return []
      const why = confirmable(c)
      if (why === false) return []
      const runKey = `confirm:${subject(c)}`
      if (why) return [{ runKey, summary: 'Order confirmation', skip: why }]
      const wait = Number(c.config.delayMinutes ?? 5)
      return [{ runKey, summary: 'Ask the customer to confirm', steps: [{ action: 'confirm_order', waitMinutes: wait, params: { kind: 'confirm', provider: provider(c), guard: 'pending', intent: `confirm:${subject(c)}` } }] }]
    }
  },
  'orders.cod_verification': {
    on: ['order.created', 'message.received'],
    plan(c) {
      if (f(c, 'order.payment') !== 'cod') return []
      if (c.event.type === 'message.received') return customerAnswer(c)
      const why = confirmable(c)
      if (why === false) return []
      // Same run key and message intent as the confirmation: one or the other, never both.
      const runKey = `confirm:${subject(c)}`
      if (why) return [{ runKey, summary: 'Cash-on-delivery check', skip: why }]
      return [{ runKey, summary: 'Ask the customer to confirm the cash-on-delivery order', steps: [{ action: 'confirm_order', waitMinutes: 5, params: { kind: 'cod', provider: provider(c), guard: 'pending', intent: `confirm:${subject(c)}` } }] }]
    }
  },
  'orders.address_correction': {
    on: ['message.received'],
    plan(c) {
      const reply = f(c, 'message.order_reply')
      return reply === 'address' || reply === 'address_text' ? [answerRun(c, reply, 'Change the delivery address')] : []
    }
  },
  'orders.reminders': {
    on: ['order.created'],
    plan(c) {
      const asks = (f(c, 'order.payment') === 'cod' && c.isOn('orders.cod_verification')) || c.isOn('orders.confirmation')
      if (!asks || confirmable(c) !== null) return []
      const every = Number(c.config.afterHours ?? 6) * 60
      const times = Math.min(3, Math.max(1, Number(c.config.maxReminders ?? 2)))
      const steps: PlannedStep[] = []
      for (let n = 1; n <= times; n++) steps.push({ action: 'confirm_order', waitMinutes: every, params: { kind: 'reminder', n, provider: provider(c), guard: 'awaiting_reply', intent: `reminder:${subject(c)}:${n}` } })
      steps.push({ action: 'mark_no_response', waitMinutes: every, params: { guard: 'awaiting_reply' } })
      return [{ runKey: `reminders:${subject(c)}`, summary: 'Remind the customer to confirm', steps }]
    }
  },
  'orders.delivery_updates': {
    on: ['order.shipped', 'order.delivered'],
    plan(c) {
      const kind = c.event.type === 'order.shipped' ? 'shipped' : 'delivered'
      if (f(c, 'order.cancelled') === true || f(c, 'order.is_test') === true) return []
      const runKey = `${kind}:${subject(c)}`
      if (f(c, 'order.has_phone') !== true) return [{ runKey, summary: kind === 'shipped' ? 'Shipping update' : 'Delivery update', skip: 'The order has no phone number.' }]
      return [{ runKey, summary: kind === 'shipped' ? 'Tell the customer the order shipped' : 'Tell the customer the order arrived', steps: [{ action: 'message_customer', waitMinutes: 0, params: { kind, provider: provider(c), intent: runKey } }] }]
    }
  },
  'orders.risk_check': {
    on: ['order.created'],
    plan(c) {
      if (f(c, 'order.is_test') === true) return []
      return [{ runKey: `risk:${subject(c)}`, summary: 'Check for duplicate or unusual orders', steps: [{ action: 'risk_check', waitMinutes: 0, params: {} }] }]
    }
  },

  /* --------------------------------------------------------------------- ads */
  // Read by the ad builder (AI text, audiences) and by ad suggestions (publish without asking).
  'ads.copy': { on: [], plan: () => [] },
  'ads.audiences': { on: [], plan: () => [] },
  'ads.auto_publish': { on: [], plan: () => [] },
  'ads.recommendations': {
    on: ['campaign.results'],
    plan(c) {
      const r = adVerdict(c)
      if (!r) return []
      // With automatic budgets on, those make (or suggest) the same change already.
      if (r.kind !== 'pause' && c.isOn('ads.auto_budget')) return []
      const runKey = `rec:${subject(c)}:${day(c)}`
      if (r.kind === 'pause') return [{ runKey, summary: 'Suggest pausing a campaign without sales', steps: [{ action: 'suggest_pause', waitMinutes: 0, params: { campaignId: subject(c), reason: r.reason } }] }]
      return [{ runKey, summary: r.kind === 'increase' ? 'Suggest a higher budget' : 'Suggest a lower budget', steps: [{ action: 'budget_change', waitMinutes: 0, params: { campaignId: subject(c), to: r.to, reason: r.reason, suggestOnly: true } }] }]
    }
  },
  'ads.auto_pause': {
    on: ['campaign.results'],
    plan(c) {
      const limit = Number(c.config.spendWithoutSale ?? 30)
      if (f(c, 'campaign.status') !== 'active') return []
      const spend = num(c, 'campaign.spend_7d') ?? 0
      if (spend < limit || (num(c, 'campaign.purchases_7d') ?? 0) > 0) return []
      return [{ runKey: `pause:${subject(c)}:${day(c)}`, summary: 'Pause a campaign that spends without sales', steps: [{ action: 'pause_campaign', waitMinutes: 0, params: { campaignId: subject(c), reason: `It spent ${c.facts['campaign.spend_7d']} in 7 days without a sale (your limit: ${limit}).` } }] }]
    }
  },
  'ads.auto_budget': {
    on: ['campaign.results'],
    plan(c) {
      const r = adVerdict(c)
      if (!r || r.kind === 'pause') return []
      return [{ runKey: `budget:${subject(c)}:${day(c)}`, summary: r.kind === 'increase' ? 'Raise the budget of a campaign that sells' : 'Lower the budget of a campaign that loses money', steps: [{ action: 'budget_change', waitMinutes: 0, params: { campaignId: subject(c), to: r.to, reason: r.reason } }] }]
    }
  },
  'ads.report': {
    on: ['schedule.daily'],
    schedule: ({ owner }) => ({ at: owner.dailySummaryAt }),
    plan: (c) => [{ runKey: c.event.dedupeKey, summary: 'Daily ad results', steps: [{ action: 'report', waitMinutes: 0, params: { kind: 'ads', force: true } }] }]
  },

  /* --------------------------------------------------------------- messaging */
  'messaging.whatsapp_ai': aiReply('whatsapp'),
  'messaging.messenger_ai': aiReply('messenger'),
  'messaging.instagram_ai': aiReply('instagram'),
  'messaging.whatsapp_away': {
    on: ['message.received'],
    plan(c) {
      if (f(c, 'message.channel') !== 'whatsapp' || f(c, 'message.first') !== true || f(c, 'message.order_reply') || c.isOn('messaging.whatsapp_ai')) return []
      return [
        {
          runKey: `away:${subject(c)}`,
          summary: 'Greet a new WhatsApp customer',
          steps: [{ action: 'reply', waitMinutes: 0, params: { template: 'Hi {{customer_name}}, thanks for your message! We’ll get back to you as soon as we can. – {{store_name}}' } }]
        }
      ]
    }
  },

  /* ---------------------------------------------------------------- business */
  'business.daily_report': {
    on: ['schedule.daily'],
    schedule: ({ owner }) => ({ at: owner.dailySummaryAt }),
    plan: (c) => (c.owner.events.daily_summary ? [{ runKey: c.event.dedupeKey, summary: 'Daily business summary', steps: [{ action: 'report', waitMinutes: 0, params: { kind: 'daily' } }] }] : [])
  },
  'business.weekly_report': {
    on: ['schedule.weekly'],
    schedule: ({ owner }) => ({ at: owner.dailySummaryAt, weekday: 1 }),
    plan: (c) => [{ runKey: c.event.dedupeKey, summary: 'Weekly report', steps: [{ action: 'report', waitMinutes: 0, params: { kind: 'weekly', force: true } }] }]
  },
  'business.monthly_report': {
    on: ['schedule.daily'],
    schedule: ({ owner }) => ({ at: owner.dailySummaryAt }),
    plan: (c) => (day(c).endsWith('-01') ? [{ runKey: c.event.dedupeKey, summary: 'Monthly report', steps: [{ action: 'report', waitMinutes: 0, params: { kind: 'monthly', force: true } }] }] : [])
  },
  'business.inventory_alerts': {
    on: ['stock.low'],
    plan(c) {
      const left = num(c, 'stock.available')
      if (left === null || left > Number(c.config.threshold ?? 5) || !c.owner.events.low_inventory) return []
      const key = `low:${subject(c)}:${day(c)}`
      return [{ runKey: key, summary: 'Low stock alert', steps: [notify('low_inventory', 'Low stock', left <= 0 ? '{{product}} is sold out.' : 'Only {{available}} left of {{product}}.', { dedupeKey: key })] }]
    }
  },
  'business.spend_alerts': {
    on: ['ads.synced'],
    plan(c) {
      if (!c.owner.events.spend_alert) return []
      const pct = Number(c.config.atPercent ?? 80) / 100
      const today = num(c, 'spend.today') ?? 0
      const month = num(c, 'spend.month') ?? 0
      const date = day(c)
      const runs: PlannedRun[] = []
      if (c.guard.dailyCap > 0 && today >= c.guard.dailyCap * pct) {
        const key = `spend-day:${date}`
        runs.push({ runKey: key, summary: 'Daily ad spend alert', steps: [notify('spend_alert', 'Ad spend today', `Ads have spent {{spend_today}} today, ${Math.round((today / c.guard.dailyCap) * 100)}% of your daily limit.`, { dedupeKey: key })] })
      }
      if (c.guard.monthlyCap > 0 && month >= c.guard.monthlyCap * pct) {
        const key = `spend-month:${date.slice(0, 7)}`
        runs.push({ runKey: key, summary: 'Monthly ad spend alert', steps: [notify('spend_alert', 'Ad spend this month', `Ads have spent {{spend_month}} this month, ${Math.round((month / c.guard.monthlyCap) * 100)}% of your monthly limit.`, { dedupeKey: key })] })
      }
      return runs
    }
  },
  'business.system_alerts': {
    // Failing automations are reported by the engine itself when this is on.
    on: ['integration.problem'],
    plan(c) {
      if (!c.owner.events.integration_problem) return []
      return [{ runKey: c.event.dedupeKey, summary: 'Connection problem alert', steps: [notify('integration_problem', '{{integration}} needs attention', '{{problem}}', { dedupeKey: c.event.dedupeKey, href: '/settings/integrations/' })] }]
    }
  }
}

function provider(c: PlanContext): 'default' | 'wa_baileys' | 'wa_cloud' {
  const p = c.config.provider
  return p === 'wa_baileys' || p === 'wa_cloud' ? p : 'default'
}

const answerRun = (c: PlanContext, reply: OrderReply, summary: string): PlannedRun => ({
  runKey: `order_reply:${String(c.event.payload.messageId ?? c.event.dedupeKey)}`,
  summary,
  steps: [{ action: 'order_reply', waitMinutes: 0, params: { reply, onCancel: c.config.onCancel === 'cancel' ? 'cancel' : 'notify', addressOn: c.isOn('orders.address_correction') } }]
})

/** Confirm and cancel; an address change too when its own automation is off (then it goes to the owner). */
function customerAnswer(c: PlanContext): PlannedRun[] {
  const reply = f(c, 'message.order_reply') as OrderReply | null
  if (!reply) return []
  if (reply === 'confirm') return [answerRun(c, reply, 'The customer confirmed')]
  if (reply === 'cancel') return [answerRun(c, reply, 'The customer wants to cancel')]
  return c.isOn('orders.address_correction') ? [] : [answerRun(c, 'address', 'The customer wants to change the address')]
}

function answersOrder(c: PlanContext): boolean {
  const reply = f(c, 'message.order_reply')
  if (!reply) return false
  const asking = c.isOn('orders.confirmation') || (f(c, 'order.payment') === 'cod' && c.isOn('orders.cod_verification'))
  return asking || ((reply === 'address' || reply === 'address_text') && c.isOn('orders.address_correction'))
}

function aiReply(channel: 'whatsapp' | 'messenger' | 'instagram'): CatalogHandler {
  return {
    on: ['message.received'],
    // An answer to an order confirmation is handled by that automation, not by the AI.
    plan: (c) => (f(c, 'message.channel') === channel && !answersOrder(c) ? [{ runKey: `ai:${String(c.event.payload.messageId ?? c.event.dedupeKey)}`, summary: 'AI reply', steps: [{ action: 'ai_reply', waitMinutes: 0, params: {} }] }] : [])
  }
}

/**
 * NEXORA's view of a campaign from its last 7 days, used by suggestions and automatic budgets. Only
 * campaigns that ran long enough to judge, with a daily budget set on the campaign.
 */
export function adVerdict(c: PlanContext): { kind: 'pause'; reason: string } | { kind: 'increase' | 'decrease'; to: number; reason: string } | null {
  if (f(c, 'campaign.status') !== 'active') return null
  const spend = num(c, 'campaign.spend_7d') ?? 0
  const purchases = num(c, 'campaign.purchases_7d') ?? 0
  const roas = num(c, 'campaign.roas_7d')
  const budget = num(c, 'campaign.daily_budget')
  const days = num(c, 'campaign.days_running')
  if (days !== null && days < 3) return null
  const judged = budget ? spend >= budget * 3 : spend >= 30
  if (!judged) return null
  if (purchases === 0) return { kind: 'pause', reason: `It spent ${c.facts['campaign.spend_7d']} in the last 7 days without a sale.` }
  if (f(c, 'campaign.budget_level') !== 'campaign' || !budget) return null
  const round = (n: number) => Math.max(1, Math.round(n * 100) / 100)
  if (roas !== null && roas >= 3 && purchases >= 3) {
    const pct = Math.min(20, c.guard.maxBudgetIncreasePct)
    if (pct <= 0) return null
    return { kind: 'increase', to: round(budget * (1 + pct / 100)), reason: `It returns ${roas.toFixed(2)}× its spend with ${purchases} sales in 7 days.` }
  }
  if (roas !== null && roas < 1) return { kind: 'decrease', to: round(budget * 0.8), reason: `It returns only ${roas.toFixed(2)}× its spend over 7 days.` }
  return null
}
