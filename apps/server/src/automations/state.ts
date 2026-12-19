import type { Prisma, PrismaClient } from '@nexora/db'
import { automationDef, type AutomationDefinition } from '@nexora/shared'

type Db = PrismaClient | Prisma.TransactionClient
export type ConfigValue = string | number | boolean

export interface AutomationRow {
  key: string
  enabled: boolean
  config: unknown
  pausedAt: Date | null
  updatedAt: Date
}

/**
 * On or off. Every automation is off until the owner switches it on, except the few marked
 * `startsOn` that only bring data into NEXORA (importing orders) or only tell the owner about
 * problems — never contacting customers or spending money.
 */
export function isOn(def: AutomationDefinition, row: Pick<AutomationRow, 'enabled'> | null | undefined): boolean {
  return row ? row.enabled : !!def.startsOn
}

export function configOf(def: AutomationDefinition, row: Pick<AutomationRow, 'config'> | null | undefined): Record<string, ConfigValue> {
  const stored = (row?.config ?? {}) as Record<string, ConfigValue>
  const known = new Set(def.config.map((f) => f.key))
  return { ...Object.fromEntries(def.config.map((f) => [f.key, f.default])), ...Object.fromEntries(Object.entries(stored).filter(([k]) => known.has(k))) }
}

/** Whether a built-in automation is on and not paused, for code outside the engine (e.g. order import). */
export async function automationActive(db: Db, businessId: string, key: string): Promise<boolean> {
  const def = automationDef(key)
  if (!def) return false
  const row = await db.automationSetting.findUnique({ where: { businessId_key: { businessId, key } }, select: { enabled: true, pausedAt: true } })
  return isOn(def, row) && !row?.pausedAt
}
