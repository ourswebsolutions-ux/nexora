import type { DateRange } from '@nexora/shared'
import { addDays } from '../automations/time'
import { invalid } from '../core/errors'

const MAX_DAYS = 400

export function checkRange(r: DateRange): void {
  if (rangeDays(r).length > MAX_DAYS) throw invalid('Choose a period of at most 13 months.', { range: 'Too long' })
}

export function rangeDays(r: DateRange): string[] {
  const out: string[] = []
  for (let d = r.from; d <= r.to && out.length < 800; d = addDays(d, 1)) out.push(d)
  return out
}

/** The same number of days immediately before. */
export function previousRange(r: DateRange): DateRange {
  return { from: addDays(r.from, -rangeDays(r).length), to: addDays(r.from, -1) }
}
