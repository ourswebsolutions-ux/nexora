import { ACTIONS, OPS_FOR, WorkflowInput, integrationDef, triggerDef, validateWorkflow, type IntegrationKind, type TriggerField, type TriggerType, type WorkflowCondition, type WorkflowStep } from '@nexora/shared'

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export type WaitUnit = 'minutes' | 'hours' | 'days'
const UNIT_MINUTES: Record<WaitUnit, number> = { minutes: 1, hours: 60, days: 1440 }

export function splitWait(minutes: number): { amount: number; unit: WaitUnit } {
  if (minutes && minutes % 1440 === 0) return { amount: minutes / 1440, unit: 'days' }
  if (minutes && minutes % 60 === 0) return { amount: minutes / 60, unit: 'hours' }
  return { amount: minutes, unit: 'minutes' }
}
export const joinWait = (amount: number, unit: WaitUnit): number => Math.max(0, Math.min(43_200, Math.round(amount) * UNIT_MINUTES[unit]))

export function waitText(minutes: number): string {
  if (!minutes) return 'right away'
  const { amount, unit } = splitWait(minutes)
  return `after ${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`
}

export const newStep = (trigger: TriggerType): WorkflowStep => ({ action: triggerDef(trigger).actions[0]!, waitMinutes: 0, provider: 'default', message: '', recheck: true })

export const emptyDraft = (): WorkflowInput => ({ name: '', templateKey: null, trigger: 'order.created', conditions: [], steps: [newStep('order.created')], schedule: { at: '09:00', weekday: 1, businessHoursOnly: false } })

export function newCondition(field: TriggerField): WorkflowCondition {
  const value = field.type === 'number' || field.type === 'money' ? 0 : field.type === 'choice' ? field.options![0]!.value : field.type === 'boolean' ? null : ''
  return { field: field.key, op: OPS_FOR[field.type][0]!.op, value }
}

/** Choosing another trigger keeps what still applies and drops conditions and actions that can't. */
export function withTrigger(d: WorkflowInput, trigger: TriggerType): WorkflowInput {
  const def = triggerDef(trigger)
  const steps = d.steps.filter((s) => def.actions.includes(s.action))
  return { ...d, trigger, conditions: d.conditions.filter((c) => def.fields.some((f) => f.key === c.field)), steps: steps.length ? steps : [newStep(trigger)] }
}

/** The same checks as the server: the schema first, then that everything fits the trigger. */
export function checkDraft(d: WorkflowInput): { data: WorkflowInput | null; errors: Record<string, string> } {
  const r = WorkflowInput.safeParse(d)
  if (!r.success) {
    const errors: Record<string, string> = {}
    for (const i of r.error.issues) {
      // "steps.0.message" belongs to step 0, which is where the message is shown.
      const key = i.path.slice(0, 2).join('.')
      errors[key] ??= i.message
    }
    return { data: null, errors }
  }
  const errors = validateWorkflow(r.data)
  return { data: Object.keys(errors).length ? null : r.data, errors }
}

export const namesOf = (groups: IntegrationKind[][]): string => groups.map((g) => g.map((k) => integrationDef(k).name).join(' or ')).join(' and ')

/** One line describing a workflow, e.g. "When an order is paid → send the customer a WhatsApp message". */
export function summarize(w: Pick<WorkflowInput, 'trigger' | 'conditions' | 'steps' | 'schedule'>): string {
  const t = triggerDef(w.trigger).label
  const when = w.trigger === 'schedule.daily' ? `Every day at ${w.schedule.at}` : w.trigger === 'schedule.weekly' ? `Every ${DAYS[w.schedule.weekday]} at ${w.schedule.at}` : `When ${t.charAt(0).toLowerCase()}${t.slice(1)}`
  const only = w.conditions.length ? ` (${w.conditions.length} condition${w.conditions.length === 1 ? '' : 's'})` : ''
  const steps = w.steps.map((s) => {
    const label = ACTIONS.find((a) => a.type === s.action)?.label ?? s.action
    return `${label.charAt(0).toLowerCase()}${label.slice(1)}${s.waitMinutes ? ` ${waitText(s.waitMinutes)}` : ''}`
  })
  return `${when}${only} → ${steps.join(', then ')}`
}
