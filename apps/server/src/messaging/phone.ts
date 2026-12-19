/** Digits of a phone number that WhatsApp confirmed, compared with what the store has. */
export function samePhone(verified: string, stored: string | null): boolean {
  if (!stored) return false
  const v = verified.replace(/\D/g, '')
  const s = stored.replace(/\D/g, '').replace(/^00/, '')
  if (!v || !s) return false
  if (v === s) return true
  // A national number ("07700 900123") has no country code: the whole rest must match, with only a
  // country code (1–3 digits) in front of it.
  const national = s.replace(/^0+/, '')
  return !stored.trim().startsWith('+') && national.length >= 9 && v.endsWith(national) && v.length - national.length <= 3
}
