/** Minimal single-font PDF writer for sample-data exports. The real PDF reports are rendered by the
 *  server in Phase 5; this keeps the Export button fully working in development. */
export function simplePdf(title: string, lines: string[]): Blob {
  const esc = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, (ch) => ({ '—': '-', '–': '-', '’': "'", '“': '"', '”': '"', '·': '-', '£': 'GBP ', '€': 'EUR ' })[ch] ?? '')
      .replace(/[\\()]/g, (m) => `\\${m}`)
  const perPage = 48
  const pages: string[][] = []
  const all = [title, '', ...lines]
  for (let i = 0; i < all.length; i += perPage) pages.push(all.slice(i, i + perPage))

  const objects: string[] = []
  const add = (body: string) => objects.push(body) // object number = index + 1
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('') // pages, filled below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const kids: number[] = []
  for (const [pi, pageLines] of pages.entries()) {
    const stream = ['BT', '/F1 10 Tf', '14 TL', '50 800 Td']
    pageLines.forEach((line, li) => {
      if (pi === 0 && li === 0) stream.push('/F1 15 Tf', `(${esc(line)}) Tj`, '/F1 10 Tf', 'T*')
      else stream.push(`(${esc(line)}) Tj`, 'T*')
    })
    stream.push('ET')
    const content = stream.join('\n')
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    const contentNo = objects.length
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNo} 0 R >>`)
    kids.push(objects.length)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return new Blob([out], { type: 'application/pdf' })
}

export function csv(rows: (string | number | null)[][]): Blob {
  const cell = (v: string | number | null) => {
    const s = v === null ? '' : String(v)
    // Neutralise spreadsheet formulas and quote when needed.
    const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  return new Blob([`﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' })
}

/** A placeholder pairing image for sample mode. It says SAMPLE and encodes nothing scannable. */
export function sampleQr(seed: number): string {
  const n = 25
  let x = seed || 1
  const next = () => ((x = (x * 1103515245 + 12345) & 0x7fffffff), x / 0x7fffffff)
  const cells: string[] = []
  const finder = (r: number, c: number) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7)
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (finder(r, c)) continue
      if (r > 9 && r < 15 && c > 6 && c < 18) continue
      if (next() > 0.52) cells.push(`<rect x="${c}" y="${r}" width="1" height="1"/>`)
    }
  const eye = (r: number, c: number) => `<rect x="${c + 0.5}" y="${r + 0.5}" width="6" height="6" fill="none" stroke="#111" stroke-width="1"/><rect x="${c + 2}" y="${r + 2}" width="3" height="3"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><g fill="#111">${cells.join('')}${eye(0, 0)}${eye(0, n - 7)}${eye(n - 7, 0)}</g><text x="12.5" y="13.6" font-family="sans-serif" font-size="2.6" font-weight="700" text-anchor="middle" fill="#111">SAMPLE</text></svg>`
  return `data:image/svg+xml;base64,${btoa(svg)}`
}
