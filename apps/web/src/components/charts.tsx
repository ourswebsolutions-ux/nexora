'use client'

import * as React from 'react'
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from 'recharts'
import { BarChart3, Table2 } from 'lucide-react'
import { Segmented, Table, TD, TH, THead, TR, cn } from '@nexora/ui'

/**
 * Chart conventions (from the data-viz method, validated palette in packages/ui/src/styles.css):
 * - series colours are fixed slots (--series-1..5), never the owner's accent colour;
 * - one y-axis only; measures with different units get separate charts;
 * - 2px lines, area wash ≈10%, hairline solid grid, recessive axes;
 * - a legend whenever there are 2+ series, a crosshair tooltip listing every series;
 * - every chart can switch to a table (accessibility + exact numbers).
 */

export interface Series<T> {
  key: keyof T & string
  label: string
  /** 1-based categorical slot. */
  slot: 1 | 2 | 3 | 4 | 5
}

const color = (slot: number) => `var(--series-${slot})`

function Legend<T>({ series }: { series: Series<T>[] }) {
  if (series.length < 2) return null
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-label="Legend">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5 text-xs text-fg-muted">
          <span className="h-0.5 w-3 rounded-full" style={{ background: color(s.slot) }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  )
}

function TooltipBox<T>({
  active,
  payload,
  label,
  series,
  formatValue,
  formatX
}: {
  active?: boolean
  payload?: { dataKey?: unknown; value?: unknown }[]
  label?: unknown
  series: Series<T>[]
  formatValue: (n: number) => string
  formatX: (x: string) => string
}) {
  if (!active || !payload?.length) return null
  return (
    <div className="min-w-40 rounded-lg border border-line bg-surface px-3 py-2 shadow-md">
      <p className="mb-1.5 text-xs text-fg-muted">{formatX(String(label))}</p>
      <ul className="space-y-1">
        {series.map((s) => {
          const p = payload.find((x) => x.dataKey === s.key)
          return (
            <li key={s.key} className="flex items-center gap-2 text-xs">
              <span className="h-0.5 w-3 rounded-full" style={{ background: color(s.slot) }} aria-hidden />
              <span className="font-semibold tabular-nums text-fg">{typeof p?.value === 'number' ? formatValue(p.value) : '—'}</span>
              <span className="text-fg-muted">{s.label}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function TimeChart<T extends Record<string, unknown>>({
  data,
  x,
  series,
  formatValue,
  formatX,
  formatTick,
  kind = 'area',
  height = 240
}: {
  data: T[]
  x: keyof T & string
  series: Series<T>[]
  formatValue: (n: number) => string
  formatX: (x: string) => string
  formatTick?: (n: number) => string
  kind?: 'area' | 'line'
  height?: number
}) {
  const id = React.useId().replace(/:/g, '')
  const axis = { stroke: 'var(--chart-axis)', tick: { fill: 'var(--fg-subtle)', fontSize: 11 }, tickLine: false }
  const common = (
    <>
      <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
      <XAxis dataKey={x as never} {...axis} axisLine={{ stroke: 'var(--chart-axis)' }} tickFormatter={(v: string) => formatX(v)} minTickGap={28} tickMargin={8} />
      <YAxis {...axis} axisLine={false} width={64} tickFormatter={(v: number) => (formatTick ?? formatValue)(v)} tickMargin={4} />
      <RTooltip
        cursor={{ stroke: 'var(--line-strong)', strokeWidth: 1 }}
        content={(p) => <TooltipBox {...(p as object)} series={series} formatValue={formatValue} formatX={formatX} />}
        isAnimationActive={false}
      />
    </>
  )
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        {kind === 'area' ? (
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              {series.map((s) => (
                <linearGradient key={s.key} id={`${id}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color(s.slot)} stopOpacity={0.14} />
                  <stop offset="100%" stopColor={color(s.slot)} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
            {common}
            {series.map((s) => (
              <Area
                key={s.key}
                type="monotone"
                dataKey={s.key as never}
                name={s.label}
                stroke={color(s.slot)}
                strokeWidth={2}
                fill={`url(#${id}-${s.key})`}
                activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        ) : (
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            {common}
            {series.map((s) => (
              <Line
                key={s.key}
                type="monotone"
                dataKey={s.key as never}
                name={s.label}
                stroke={color(s.slot)}
                strokeWidth={2}
                strokeLinecap="round"
                activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        )}
      </ResponsiveContainer>
    </div>
  )
}

/** Title, legend and a Chart/Table switch around any time chart. */
export function ChartFrame<T extends Record<string, unknown>>({
  title,
  description,
  data,
  x,
  series,
  formatValue,
  formatX,
  formatTick,
  kind,
  height,
  actions,
  className,
  empty
}: {
  title: string
  description?: React.ReactNode
  data: T[]
  x: keyof T & string
  series: Series<T>[]
  formatValue: (n: number) => string
  formatX: (x: string) => string
  formatTick?: (n: number) => string
  kind?: 'area' | 'line'
  height?: number
  actions?: React.ReactNode
  className?: string
  empty?: React.ReactNode
}) {
  const [view, setView] = React.useState<'chart' | 'table'>('chart')
  return (
    <section className={cn('rounded-xl border border-line bg-surface shadow-sm', className)} aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-1 pt-3.5">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-fg">{title}</h2>
          {description ? <p className="mt-0.5 text-xs text-fg-muted">{description}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {actions}
          {!empty ? (
            <Segmented
              size="sm"
              label={`${title} view`}
              value={view}
              onChange={setView}
              options={[
                { value: 'chart', label: <BarChart3 className="size-3.5" aria-hidden />, name: 'Chart' },
                { value: 'table', label: <Table2 className="size-3.5" aria-hidden />, name: 'Table' }
              ]}
            />
          ) : null}
        </div>
      </div>
      {empty ? (
        empty
      ) : view === 'chart' ? (
        <div className="px-2 pb-3 pt-2">
          <div className="px-2 pb-2">
            <Legend series={series} />
          </div>
          <TimeChart data={data} x={x} series={series} formatValue={formatValue} formatX={formatX} formatTick={formatTick} kind={kind} height={height} />
        </div>
      ) : (
        <div className="max-h-[300px] overflow-y-auto border-t border-line">
          <Table>
            <THead>
              <tr>
                <TH>Date</TH>
                {series.map((s) => (
                  <TH key={s.key} align="right">
                    {s.label}
                  </TH>
                ))}
              </tr>
            </THead>
            <tbody>
              {data.map((row) => (
                <TR key={String(row[x])}>
                  <TD>{formatX(String(row[x]))}</TD>
                  {series.map((s) => (
                    <TD key={s.key} align="right">
                      {typeof row[s.key] === 'number' ? formatValue(row[s.key] as number) : '—'}
                    </TD>
                  ))}
                </TR>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </section>
  )
}

/** A thin proportional bar for table cells (one hue; the number beside it carries the value). */
export function InlineBar({ value, max, slot = 1 }: { value: number; max: number; slot?: 1 | 2 | 3 }) {
  const pct = max > 0 ? Math.max(2, Math.min(100, (value / max) * 100)) : 0
  return (
    <span className="block h-1.5 w-full max-w-28 overflow-hidden rounded-full bg-muted" aria-hidden>
      <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: `var(--series-${slot})` }} />
    </span>
  )
}
