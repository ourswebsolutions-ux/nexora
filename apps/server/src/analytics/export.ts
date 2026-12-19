import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { CellType, Report } from '@nexora/shared'
import PDFDocument from 'pdfkit'
import { money } from '../automations/conditions'
import { rangeText } from './reports.service'

type Cell = string | number | null

export interface ExportedFile {
  name: string
  type: string
  data: Buffer
}

export async function exportReport(r: Report, format: 'csv' | 'pdf', business: string): Promise<ExportedFile> {
  const name = `${r.title.replace(/–/g, 'to').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}.${format}`
  return format === 'csv' ? { name, type: 'text/csv; charset=utf-8', data: Buffer.from(csv(r, business), 'utf8') } : { name, type: 'application/pdf', data: await pdf(r, business) }
}

/* --------------------------------------------------------------------- CSV ---- */

/** Plain numbers for spreadsheets. Text that a spreadsheet would run as a formula is made harmless. */
function field(v: Cell): string {
  if (v === null) return ''
  if (typeof v === 'number') return String(v)
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\n\r;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

const heading = (label: string, type: CellType, currency: string) => (type === 'money' ? `${label} (${currency})` : type === 'usd' ? `${label} (USD)` : type === 'percent' ? `${label} (%)` : label)

export function csv(r: Report, business: string): string {
  const rows: Cell[][] = [[r.title], [business], ['Currency', r.currency], ['Period', rangeText(r.range)], []]
  for (const s of r.sections) {
    rows.push([s.title])
    if (s.figures.length) {
      rows.push(['Figure', 'This period', 'Period before', 'Note'])
      for (const f of s.figures) rows.push([heading(f.label, f.type, r.currency), f.value, f.previous, f.note])
      rows.push([])
    }
    if (s.table) {
      rows.push(s.table.columns.map((c) => heading(c.label, c.type, r.currency)))
      rows.push(...s.table.rows)
    }
    if (s.note) rows.push([s.note])
    rows.push([])
  }
  if (r.observations.length) rows.push(['What stands out (calculated from your records)'], ...r.observations.map((o) => [o.title, o.detail]), [])
  if (r.ai.summary) {
    rows.push(['AI summary'], [r.ai.summary], [])
    if (r.ai.suggestions.length) rows.push(['AI suggestions (advice, nothing was changed)'], ...r.ai.suggestions.map((s) => [s.title, s.detail]), [])
  }
  // The mark at the start makes Excel read the file as UTF-8.
  return '\uFEFF' + rows.map((row) => row.map(field).join(',')).join('\r\n') + '\r\n'
}

/* --------------------------------------------------------------------- PDF ---- */

export function cellText(v: Cell, type: CellType, currency: string): string {
  if (v === null) return '–'
  if (typeof v === 'string') return v
  if (type === 'money') return money(v, currency)
  if (type === 'usd') return money(v, 'USD')
  if (type === 'percent') return `${v}%`
  if (type === 'ratio') return `${v}×`
  return new Intl.NumberFormat('en').format(v)
}

const INK = '#16181d'
const MUTED = '#667085'
const LINE = '#e4e7ec'
const FONTS = join(dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')), 'ttf')

/** A4 with the product's own layout. DejaVu Sans covers Latin, Greek, Cyrillic and currency signs. */
export function pdf(r: Report, business: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: r.title, Author: business } })
  doc.registerFont('body', join(FONTS, 'DejaVuSans.ttf'))
  doc.registerFont('bold', join(FONTS, 'DejaVuSans-Bold.ttf'))
  const chunks: Buffer[] = []
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  const left = doc.page.margins.left
  const width = doc.page.width - left * 2
  const bottom = () => doc.page.height - doc.page.margins.bottom - 16
  const room = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage()
  }
  const text = (s: string, font: 'body' | 'bold', size: number, color = INK, gap = 4) => {
    doc.font(font).fontSize(size).fillColor(color)
    room(Math.min(doc.heightOfString(s, { width }), 120))
    doc.text(s, left, doc.y, { width })
    doc.y += gap
  }

  text(r.title, 'bold', 18, INK, 2)
  text(`${business} · made on ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(new Date(r.createdAt))}`, 'body', 9, MUTED, 14)

  if (r.ai.summary) {
    text('Summary by AI', 'bold', 12)
    text(r.ai.summary, 'body', 9.5, INK, 12)
  }
  if (r.observations.length) {
    text('What stands out', 'bold', 12, INK, 2)
    text('Calculated from your records', 'body', 8, MUTED)
    for (const o of r.observations) {
      text(o.title, 'bold', 9, INK, 1)
      text(o.detail, 'body', 8.5, MUTED, 6)
    }
    doc.y += 8
  }
  if (r.ai.suggestions.length) {
    text('Suggestions by AI', 'bold', 12, INK, 2)
    text('Advice for you to decide on. Nothing was changed.', 'body', 8, MUTED)
    for (const s of r.ai.suggestions) {
      text(s.title, 'bold', 9, INK, 1)
      text(s.detail, 'body', 8.5, MUTED, 6)
    }
    doc.y += 8
  }

  for (const s of r.sections) {
    room(90)
    text(s.title, 'bold', 13, INK, 6)
    if (s.figures.length) {
      table(
        [{ label: 'Figure', share: 0.5 }, { label: 'This period', share: 0.25, right: true }, { label: 'Period before', share: 0.25, right: true }],
        s.figures.map((f) => [f.note ? `${f.label}\n${f.note}` : f.label, cellText(f.value, f.type, r.currency), cellText(f.previous, f.type, r.currency)])
      )
    }
    if (s.table) {
      const cols = s.table.columns
      const first = cols.length > 4 ? 0.3 : 0.5
      if (s.table.rows.length) {
        table(
          cols.map((c, i) => ({ label: c.label, share: i === 0 ? first : (1 - first) / (cols.length - 1), right: i > 0 && c.type !== 'text' })),
          s.table.rows.map((row) => row.map((v, i) => cellText(v, cols[i]!.type, r.currency)))
        )
      } else text('Nothing in this period.', 'body', 9, MUTED)
    }
    if (s.note) text(s.note, 'body', 8, MUTED)
    doc.y += 12
  }

  const pages = doc.bufferedPageRange()
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i)
    doc.page.margins.bottom = 0
    doc.font('body').fontSize(7.5).fillColor(MUTED).text(`${business} · page ${i + 1} of ${pages.count}`, left, doc.page.height - 32, { width, align: 'right', lineBreak: false })
  }
  doc.end()
  return done

  function table(cols: { label: string; share: number; right?: boolean }[], rows: string[][]) {
    const pad = 4
    const draw = (cells: string[], font: 'body' | 'bold', color: string) => {
      doc.font(font).fontSize(8)
      const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: cols[i]!.share * width - pad * 2 }))) + pad * 2
      if (doc.y + h > bottom()) {
        doc.addPage()
        if (font === 'body') draw(cols.map((c) => c.label), 'bold', MUTED)
      }
      const y = doc.y
      let x = left
      doc.font(font).fontSize(8).fillColor(color)
      cells.forEach((c, i) => {
        const w = cols[i]!.share * width
        doc.text(c, x + pad, y + pad, { width: w - pad * 2, align: cols[i]!.right ? 'right' : 'left' })
        x += w
      })
      doc.moveTo(left, y + h).lineTo(left + width, y + h).lineWidth(0.5).strokeColor(LINE).stroke()
      doc.x = left
      doc.y = y + h
    }
    draw(cols.map((c) => c.label), 'bold', MUTED)
    for (const row of rows) draw(row, 'body', INK)
    doc.y += 6
  }
}
