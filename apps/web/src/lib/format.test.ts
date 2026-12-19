import { describe, expect, it } from 'vitest'
import { makeFormatters } from './format'

describe('formatters', () => {
  const f = makeFormatters('USD', 'UTC', 'en-US')

  it('shows a dash for missing values instead of zero', () => {
    expect(f.money(null)).toBe('—')
    expect(f.number(undefined)).toBe('—')
    expect(f.percent(null)).toBe('—')
    expect(f.ratio(null)).toBe('—')
  })

  it('formats money in the business currency', () => {
    expect(f.money(12.5)).toBe('$12.50')
    expect(f.money(1234.56)).toBe('$1,235')
    expect(f.money(1234.56, { cents: true })).toBe('$1,234.56')
    expect(f.money(25_000, { compact: true })).toBe('$25K')
    expect(makeFormatters('GBP', 'UTC', 'en-GB').money(9.99)).toBe('£9.99')
  })

  it('formats ratios and percentages', () => {
    expect(f.ratio(3.456)).toBe('3.46×')
    expect(f.percent(12.345)).toBe('12.3%')
  })

  it('treats report days as calendar days, whatever the time zone', () => {
    expect(f.day('2026-03-01')).toBe('Mar 1')
    expect(makeFormatters('USD', 'Pacific/Honolulu', 'en-US').day('2026-03-01')).toBe('Mar 1')
  })

  it('describes recent times in words', () => {
    expect(f.relative(new Date().toISOString())).toBe('just now')
    expect(f.relative(new Date(Date.now() - 5 * 60_000).toISOString())).toBe('5 minutes ago')
  })
})
