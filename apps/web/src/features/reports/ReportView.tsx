'use client'

import type { CellType, Report, ReportSection } from '@nexora/shared'
import { Panel, PanelHeader, TD, TH, THead, TR, Table, cn } from '@nexora/ui'
import { AiText, Facts, MissingCosts } from '@/features/analytics/Findings'
import type { Formatters } from '@/lib/format'

type Cell = string | number | null

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })

function show(v: Cell, type: CellType, fmt: Formatters): string {
  if (v === null) return '—'
  if (typeof v === 'string') return v
  if (type === 'money') return fmt.money(v, { cents: true })
  if (type === 'usd') return usd.format(v)
  if (type === 'percent') return fmt.percent(v)
  if (type === 'ratio') return fmt.ratio(v)
  return fmt.number(Math.round(v * 100) / 100)
}

// Grid lines are drawn by the cells, so a short last row leaves no grey gap; the panel clips the outer ones.
function Section({ s, fmt }: { s: ReportSection; fmt: Formatters }) {
  const strong = new Set(['Net revenue', 'Gross profit', 'Net profit'])
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title={s.title} />
      {s.figures.length ? (
        <dl className="-mb-px -mr-px grid grid-cols-2 border-t border-line sm:grid-cols-3 lg:grid-cols-4 [&>*]:border-b [&>*]:border-r [&>*]:border-line">
          {s.figures.map((f) => (
            <div key={f.label} className="px-4 py-3">
              <dt className="text-xs text-fg-muted">{f.label}</dt>
              <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                <span className={cn('text-base font-semibold tabular-nums', f.value === null && 'font-normal text-fg-subtle')}>{show(f.value, f.type, fmt)}</span>
                {typeof f.value === 'number' && typeof f.previous === 'number' ? <span className="text-2xs text-fg-subtle">before: {show(f.previous, f.type, fmt)}</span> : null}
              </dd>
              {f.note ? <p className="mt-0.5 text-2xs text-fg-subtle">{f.note}</p> : null}
            </div>
          ))}
        </dl>
      ) : null}
      {s.table ? (
        s.table.rows.length ? (
          <div className="max-h-[480px] overflow-y-auto border-t border-line">
            <Table>
              <THead>
                <tr>
                  {s.table.columns.map((c) => (
                    <TH key={c.label} align={c.type === 'text' ? 'left' : 'right'}>
                      {c.label}
                    </TH>
                  ))}
                </tr>
              </THead>
              <tbody>
                {s.table.rows.map((row, i) => (
                  <TR key={i}>
                    {row.map((v, j) => {
                      const type = s.table!.columns[j]?.type ?? 'text'
                      return (
                        <TD key={j} align={type === 'text' ? 'left' : 'right'} className={cn(j === 0 && 'max-w-72 truncate text-fg', strong.has(String(row[0])) && s.title === 'Profit' && 'font-semibold text-fg')}>
                          {show(v, type, fmt)}
                        </TD>
                      )
                    })}
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        ) : (
          <p className="border-t border-line px-4 py-3 text-[13px] text-fg-muted">Nothing to list in this period.</p>
        )
      ) : null}
      {s.note ? <p className="border-t border-line bg-subtle px-4 py-2.5 text-xs text-fg-muted">{s.note}</p> : null}
    </Panel>
  )
}

export function ReportView({ r, fmt }: { r: Report; fmt: Formatters }) {
  return (
    <div className="space-y-4">
      <MissingCosts items={r.missing} title="Some costs were missing when this report was made" />
      {r.sections.map((s) => (
        <Section key={s.title} s={s} fmt={fmt} />
      ))}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Facts items={r.observations} />
        <AiText ai={r.ai} facts={r.observations} />
      </div>
    </div>
  )
}
