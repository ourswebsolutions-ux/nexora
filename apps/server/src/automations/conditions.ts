import { OPS_FOR, triggerDef, type TriggerType, type WorkflowCondition } from '@nexora/shared'

/** What an automation knows about the thing that happened: condition fields and message variables. */
export type FactValue = string | number | boolean | null
export type Facts = Record<string, FactValue>

export interface ConditionResult {
  ok: boolean
  /** Plain-language description of each condition that did not hold. */
  failed: string[]
}

function holds(c: WorkflowCondition, actual: FactValue): boolean {
  switch (c.op) {
    case 'is_true':
      return actual === true
    case 'is_false':
      return actual === false
    case 'eq':
      return typeof actual === 'string' && typeof c.value === 'string' ? actual.toLowerCase() === c.value.toLowerCase() : actual === c.value
    case 'neq':
      return typeof actual === 'string' && typeof c.value === 'string' ? actual.toLowerCase() !== c.value.toLowerCase() : actual !== c.value
    case 'contains':
    case 'not_contains': {
      if (typeof actual !== 'string' || typeof c.value !== 'string') return false
      const found = actual.toLowerCase().includes(c.value.toLowerCase())
      return c.op === 'contains' ? found : !found
    }
    default: {
      // A missing number never satisfies a comparison.
      if (typeof actual !== 'number' || typeof c.value !== 'number') return false
      if (c.op === 'gt') return actual > c.value
      if (c.op === 'gte') return actual >= c.value
      if (c.op === 'lt') return actual < c.value
      return actual <= c.value
    }
  }
}

/** Describes a condition the way the builder shows it: "Order total is at least 200". */
export function describeCondition(trigger: TriggerType, c: WorkflowCondition): string {
  const f = triggerDef(trigger).fields.find((x) => x.key === c.field)
  if (!f) return c.field
  const op = OPS_FOR[f.type].find((o) => o.op === c.op)?.label ?? c.op
  if (f.type === 'boolean') return `${f.label}: ${op}`
  const value = f.type === 'choice' ? (f.options?.find((o) => o.value === c.value)?.label ?? String(c.value)) : String(c.value)
  return `${f.label} ${op} ${value}`
}

/** Every condition must hold (AND). */
export function evaluate(trigger: TriggerType, conditions: WorkflowCondition[], facts: Facts): ConditionResult {
  const failed = conditions.filter((c) => !holds(c, facts[c.field] ?? null)).map((c) => describeCondition(trigger, c))
  return { ok: failed.length === 0, failed }
}

/** Fills {{variables}}. Unknown or empty variables become an empty string, never "undefined". */
export function render(template: string, vars: Facts): string {
  return template
    .replace(/\{\{\s*([a-z_0-9]+)\s*\}\}/g, (_, k: string) => {
      const v = vars[k]
      return v === null || v === undefined ? '' : String(v)
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}
