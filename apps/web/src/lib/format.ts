'use client'

import { useMemo } from 'react'
import { useApi } from './api/hooks'

export interface Formatters {
  currency: string
  money: (n: number | null | undefined, opts?: { compact?: boolean; cents?: boolean }) => string
  number: (n: number | null | undefined, opts?: { compact?: boolean }) => string
  percent: (n: number | null | undefined, digits?: number) => string
  ratio: (n: number | null | undefined) => string
  date: (iso: string) => string
  dateTime: (iso: string) => string
  time: (iso: string) => string
  relative: (iso: string) => string
  day: (day: string, style?: 'short' | 'long') => string
}

const DASH = '—'

export function makeFormatters(currency = 'USD', timeZone?: string, locale?: string): Formatters {
  const tz = timeZone || undefined
  const moneyFmt = new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2 })
  const moneyWhole = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 0 })
  const moneyCompact = new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 })
  const num = new Intl.NumberFormat(locale)
  const numCompact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
  const dateFmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz })
  const dateTimeFmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz })
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: tz })
  const dayShort = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  const dayLong = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const rel = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })

  return {
    currency,
    money: (n, o = {}) => (n == null ? DASH : o.compact && Math.abs(n) >= 10_000 ? moneyCompact.format(n) : o.cents === false || (Math.abs(n) >= 1000 && !o.cents) ? moneyWhole.format(n) : moneyFmt.format(n)),
    number: (n, o = {}) => (n == null ? DASH : o.compact && Math.abs(n) >= 10_000 ? numCompact.format(n) : num.format(n)),
    percent: (n, digits = 1) => (n == null ? DASH : `${n.toFixed(digits)}%`),
    ratio: (n) => (n == null ? DASH : `${n.toFixed(2)}×`),
    date: (iso) => dateFmt.format(new Date(iso)),
    dateTime: (iso) => dateTimeFmt.format(new Date(iso)),
    time: (iso) => timeFmt.format(new Date(iso)),
    relative: (iso) => {
      const diff = (new Date(iso).getTime() - Date.now()) / 1000
      const abs = Math.abs(diff)
      if (abs < 45) return 'just now'
      if (abs < 3600) return rel.format(Math.round(diff / 60), 'minute')
      if (abs < 86400) return rel.format(Math.round(diff / 3600), 'hour')
      if (abs < 86400 * 7) return rel.format(Math.round(diff / 86400), 'day')
      return dateFmt.format(new Date(iso))
    },
    day: (day, style = 'short') => (style === 'long' ? dayLong : dayShort).format(new Date(`${day}T00:00:00Z`))
  }
}

/** Formatters bound to the business currency and timezone. */
export function useFormat(): Formatters {
  const { data } = useApi('business.get', {}, { staleTime: 5 * 60_000 })
  return useMemo(() => makeFormatters(data?.currency ?? 'USD', data?.timezone), [data?.currency, data?.timezone])
}
