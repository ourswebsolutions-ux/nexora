import { render, type Facts } from './conditions'
import type { StepParams } from './types'

/** Customer messages of the built-in automations. Workflows bring their own text. */
const CUSTOMER_TEXT: Record<string, string> = {
  confirm: 'Hi {{customer_first_name}}, thank you for your order {{order_number}} ({{order_total}}) at {{store_name}}! Please reply “Confirm” to confirm it, or “Change address” or “Cancel”.',
  cod: 'Hi {{customer_first_name}}, you ordered {{order_number}} ({{order_total}}) from {{store_name}} with cash on delivery. Please reply “Confirm” so we can ship it, or “Change address” or “Cancel”.',
  reminder: 'Hi {{customer_first_name}}, a quick reminder to confirm your order {{order_number}} from {{store_name}}. Reply “Confirm”, “Change address” or “Cancel”.',
  shipped_tracking: 'Hi {{customer_first_name}}, your order {{order_number}} from {{store_name}} is on its way! Track it here: {{tracking_url}}',
  shipped: 'Hi {{customer_first_name}}, your order {{order_number}} from {{store_name}} is on its way!',
  delivered: 'Hi {{customer_first_name}}, your order {{order_number}} has been delivered. Thank you for shopping with {{store_name}}!'
}
/** Quick answers under a confirmation request. */
export const BUTTONS = ['Confirm', 'Change address', 'Cancel']

/** The text a customer message step sends: the workflow's own text, or the built-in one for its kind. */
export function customerMessage(p: StepParams, vars: Facts): string {
  if (p.template) return render(p.template, vars)
  const kind = p.kind === 'shipped' && vars.tracking_url ? 'shipped_tracking' : (p.kind ?? 'confirm')
  return render(CUSTOMER_TEXT[kind] ?? '', vars)
}
