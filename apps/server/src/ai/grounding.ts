/**
 * Checks that what the AI wrote is backed by the records it was given. The AI is asked to use only
 * those records; this is the part that doesn't rely on it doing so.
 */

const NUMBER = /\d{1,3}(?:[.,'’\u00a0\u202f]\d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,]\d+)?/g
const URL = /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+/gi

/** Arabic-Indic, Persian, Devanagari, Bengali and full-width digits as 0–9. */
export function asciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹०-९০-৯０-９]/g, (ch) => {
    const c = ch.codePointAt(0)!
    const base = [0x0660, 0x06f0, 0x0966, 0x09e6, 0xff10].find((b) => c >= b && c <= b + 9)!
    return String(c - base)
  })
}

interface Reading {
  value: number
  decimals: number
}

/**
 * What a written number can mean: "1.234" is 1234 in some countries and 1.234 in others; "1.234,50"
 * is only 1234.5. The usual reading comes first.
 */
function readings(token: string): Reading[] {
  const t = token.replace(/[\s\u00a0\u202f'’]/g, '')
  const marks = [...t.matchAll(/[.,]/g)]
  const whole = { value: Number(t.replace(/[.,]/g, '')), decimals: 0 }
  if (!marks.length) return [whole]
  const last = marks.at(-1)!
  const fraction = t.slice(last.index + 1)
  const decimal = { value: Number(`${t.slice(0, last.index).replace(/[.,]/g, '')}.${fraction}`), decimals: fraction.length }
  if (new Set(marks.map((m) => m[0])).size > 1) return [decimal]
  if (marks.length > 1) return [whole]
  return /^\d{1,3}[.,]\d{3}$/.test(t) ? (fraction === '000' ? [whole] : [whole, decimal]) : [decimal]
}

export function numbersIn(text: string): { token: string; readings: Reading[] }[] {
  return [...asciiDigits(text).matchAll(NUMBER)].map((m) => ({ token: m[0], readings: readings(m[0]) }))
}

/**
 * Figures in `answer` that appear nowhere in `facts`. A rounded version of a fact counts as that
 * fact (12.3 for 12.34). Ignored: numbering at the start of a line, and counts up to `small`.
 */
export function unsupportedNumbers(answer: string, facts: string, opts: { small?: number } = {}): string[] {
  const known = [...new Set(numbersIn(facts).flatMap((n) => n.readings.map((r) => r.value)))]
  const small = opts.small ?? 2
  const body = answer.replace(URL, ' ').replace(/^\s*\d{1,2}[.)]\s/gm, ' ')
  const bad: string[] = []
  for (const { token, readings: meant } of numbersIn(body)) {
    // Facts count with every reading, an answer only with the usual one: "5,000" must not pass because a 5 is known.
    const fine = meant.slice(0, 1).some(({ value, decimals }) => {
      if (decimals === 0 && value <= small) return true
      // Exactly a fact, or a fact with decimals rounded to what was written.
      const rounding = 0.5 * 10 ** -decimals + 1e-9
      return known.some((k) => Math.abs(k - value) < 1e-9 || (!Number.isInteger(k) && Math.abs(k - value) <= rounding))
    })
    if (!fine) bad.push(token)
  }
  return [...new Set(bad)]
}

/** Links and e-mail addresses in `answer` that appear nowhere in `facts`. */
export function unsupportedLinks(answer: string, facts: string): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[.,;:!?)\]]+$/, '').replace(/\/$/, '')
  const all = norm(facts)
  const found = [...answer.matchAll(URL)].map((m) => m[0]).concat([...answer.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)].map((m) => m[0]))
  return [...new Set(found.filter((l) => !all.includes(norm(l))))]
}

/* --------------------------------------------------------- sensitive data ---- */

function luhn(digits: string): boolean {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2
    sum += d
  }
  return sum % 10 === 0
}

/** Removes card numbers, security codes and passwords customers type, before text leaves NEXORA for an AI provider. */
export function redact(text: string): string {
  return text
    .replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
      const d = m.replace(/\D/g, '')
      return d.length >= 13 && d.length <= 19 && luhn(d) ? '[card number removed]' : m
    })
    .replace(/\b(cvv2?|cvc|security code|pin(?: code)?|password|passcode)\b(\s*(?:is|:|=)?\s*)\S+/gi, '$1$2[removed]')
}

/** "+447700900123" → "…0123": enough to recognise, not enough to call. */
export const maskPhone = (p: string | null | undefined): string => (p ? `…${p.replace(/\D/g, '').slice(-4)}` : '')
