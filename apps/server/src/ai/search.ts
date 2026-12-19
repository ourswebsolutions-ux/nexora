/**
 * Keyword search in memory (BM25), for a business's own knowledge and products: a few hundred
 * entries, no extra service, the same results with every AI provider. Works on words for alphabetic
 * scripts and on pairs of characters for scripts written without spaces.
 */

const STOP = new Set('a an and are at be by can could do does for from have has how i if in is it me my of on or our please the there this to was we what when where which will with you your hi hello hey thanks thank'.split(' '))
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}]/u

export function terms(text: string): string[] {
  const out: string[] = []
  const t = text.normalize('NFKD').replace(/(?<=\p{Script=Latin})\p{M}+/gu, '').toLowerCase()
  for (const w of t.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
    if (NO_SPACES.test(w)) {
      const ch = [...w]
      if (ch.length === 1) out.push(w)
      for (let i = 0; i < ch.length - 1; i++) out.push(ch[i]! + ch[i + 1]!)
      continue
    }
    if (STOP.has(w)) continue
    out.push(stem(w))
  }
  return out
}

/** Light English endings only, so "shipping"/"ships" and "returns"/"return" meet. Other languages pass through. */
function stem(w: string): string {
  if (w.length <= 3 || /\d/.test(w)) return w
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`
  for (const end of ['ing', 'ed', 'es', 's']) {
    if (w.endsWith(end) && w.length - end.length >= 3 && !(end === 's' && w.endsWith('ss'))) {
      const base = w.slice(0, -end.length)
      return base.length > 3 && base.at(-1) === base.at(-2) && !/[ls]/.test(base.at(-1)!) ? base.slice(0, -1) : base.replace(/e$/, '')
    }
  }
  return w.replace(/e$/, '')
}

export interface Ranked<T> {
  item: T
  score: number
}

/** Items that share at least one meaningful word with the query, best first. */
export function rank<T>(query: string, items: T[], text: (item: T) => { title: string; body: string }, limit: number): Ranked<T>[] {
  const q = [...new Set(terms(query))]
  if (!q.length || !items.length) return []
  const docs = items.map((item) => {
    const { title, body } = text(item)
    const counts = new Map<string, number>()
    // A match in the title says more than one in the text.
    for (const w of terms(title)) counts.set(w, (counts.get(w) ?? 0) + 3)
    for (const w of terms(body)) counts.set(w, (counts.get(w) ?? 0) + 1)
    let length = 0
    for (const n of counts.values()) length += n
    return { item, counts, length }
  })
  const avg = docs.reduce((s, d) => s + d.length, 0) / docs.length || 1
  const idf = new Map(q.map((w) => {
    const n = docs.filter((d) => d.counts.has(w)).length
    return [w, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))]
  }))
  return docs
    .map((d) => ({ item: d.item, score: q.reduce((s, w) => { const f = d.counts.get(w) ?? 0; return f ? s + idf.get(w)! * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * d.length) / avg))) : s }, 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

/** Splits long text into pieces of about `size` characters, on paragraph and sentence ends. */
export function chunks(text: string, size = 1200): string[] {
  const clean = text.replace(/\r\n?/g, '\n').trim()
  if (clean.length <= size * 1.3) return clean ? [clean] : []
  const parts = clean.split(/\n\s*\n/).flatMap((p) => (p.length <= size * 1.3 ? [p] : (p.match(/[^.!?。！？\n]+[.!?。！？\n]*/gu) ?? [p])))
  const out: string[] = []
  let cur = ''
  for (const part of parts) {
    for (let rest = part; rest; rest = rest.slice(size)) {
      const piece = rest.slice(0, size)
      if (cur && cur.length + piece.length > size) {
        out.push(cur.trim())
        cur = ''
      }
      cur += (cur ? (part.length > 80 ? '\n' : ' ') : '') + piece
      if (rest.length <= size) break
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
