import type { DateRange, Granularity } from '@nexora/shared'

export type RangePreset = 'today' | '7d' | '30d' | '90d' | 'mtd' | 'custom'

export const RANGE_PRESETS: { id: Exclude<RangePreset, 'custom'>; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: 'mtd', label: 'This month' }
]

export function toDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function presetRange(preset: Exclude<RangePreset, 'custom'>, now = new Date()): DateRange {
  const to = toDay(now)
  const back = (n: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() - n)
    return toDay(d)
  }
  switch (preset) {
    case 'today':
      return { from: to, to }
    case '7d':
      return { from: back(6), to }
    case '30d':
      return { from: back(29), to }
    case '90d':
      return { from: back(89), to }
    case 'mtd':
      return { from: `${to.slice(0, 8)}01`, to }
  }
}

export function rangeDays(r: DateRange): number {
  return Math.round((new Date(`${r.to}T00:00:00Z`).getTime() - new Date(`${r.from}T00:00:00Z`).getTime()) / 86400_000) + 1
}

/** Sensible chart grouping for a range length. */
export function defaultGranularity(r: DateRange): Granularity {
  const days = rangeDays(r)
  return days > 120 ? 'month' : days > 45 ? 'week' : 'day'
}
