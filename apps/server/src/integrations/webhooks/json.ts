/**
 * JSON.parse that keeps large integers exact. Shopify ids (e.g. 820982911946154508) are larger
 * than JavaScript numbers can represent, so integers of 16+ digits outside strings become strings
 * before parsing. Strings and every other value are untouched.
 */
export function parseJsonKeepingIds(text: string): unknown {
  let out = ''
  let inString = false
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (inString) {
      out += ch
      if (ch === '\\') {
        out += text[i + 1] ?? ''
        i += 2
        continue
      }
      if (ch === '"') inString = false
      i++
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i++
      continue
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let j = i + 1
      while (j < text.length && /[0-9.eE+-]/.test(text[j]!)) j++
      const num = text.slice(i, j)
      out += /^-?\d{16,}$/.test(num) ? `"${num}"` : num
      i = j
      continue
    }
    out += ch
    i++
  }
  return JSON.parse(out)
}
