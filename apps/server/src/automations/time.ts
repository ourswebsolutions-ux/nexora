/**
 * Time-zone arithmetic for schedules and business hours, with the platform's Intl data only
 * (no date library). Every schedule in NEXORA is in the business's own time zone, including
 * across daylight-saving changes.
 */

export interface LocalParts {
  /** YYYY-MM-DD in the time zone. */
  date: string
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number
  /** HH:MM, 24-hour. */
  time: string
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' })
    formatters.set(tz, f)
  }
  return f
}

/** A valid IANA zone, or UTC. */
export function safeZone(tz: string | null | undefined): string {
  if (!tz) return 'UTC'
  try {
    formatter(tz)
    return tz
  } catch {
    return 'UTC'
  }
}

function parts(tz: string, at: Date): Record<string, string> {
  return Object.fromEntries(formatter(tz).formatToParts(at).map((p) => [p.type, p.value]))
}

export function localParts(tz: string, at: Date = new Date()): LocalParts {
  const p = parts(tz, at)
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAYS[p.weekday!] ?? 0, time: `${p.hour}:${p.minute}` }
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>()

/**
 * The date (YYYY-MM-DD) in `tz` at an instant: the same as `localParts(tz, at).date`, several
 * times faster, for turning many rows into days.
 */
export function localDate(tz: string, at: Date): string {
  let f = dateFormatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    dateFormatters.set(tz, f)
  }
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(f.format(at))
  return m ? `${m[3]}-${m[1]}-${m[2]}` : localParts(tz, at).date
}

/** Offset of the zone from UTC at an instant, in milliseconds. */
function offsetMs(tz: string, at: number): number {
  const p = parts(tz, new Date(at))
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second))
  return asUtc - Math.floor(at / 1000) * 1000
}

/**
 * The instant at which the wall clock in `tz` shows `date` `time`. A time skipped by a
 * daylight-saving jump resolves to just after the jump.
 */
export function zonedTime(tz: string, date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const [h, mi] = time.split(':').map(Number) as [number, number]
  const guess = Date.UTC(y, m - 1, d, h, mi)
  let at = guess - offsetMs(tz, guess)
  at = guess - offsetMs(tz, at)
  return new Date(at)
}

/** The calendar date `days` after `date` (YYYY-MM-DD). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

export interface BusinessHours {
  days: number[]
  from: string
  to: string
}

export function withinHours(hours: BusinessHours, tz: string, at: Date = new Date()): boolean {
  const l = localParts(tz, at)
  return hours.days.includes(l.weekday) && l.time >= hours.from && l.time < hours.to
}

/**
 * `at` itself when the business is open then, otherwise the next opening time. With no open days
 * it returns `at` unchanged (nothing to wait for).
 */
export function nextOpening(hours: BusinessHours, tz: string, at: Date): Date {
  if (!hours.days.length || withinHours(hours, tz, at)) return at
  const today = localParts(tz, at).date
  for (let i = 0; i <= 7; i++) {
    const date = addDays(today, i)
    const open = zonedTime(tz, date, hours.from)
    if (open.getTime() <= at.getTime()) continue
    if (hours.days.includes(localParts(tz, open).weekday)) return open
  }
  return at
}
