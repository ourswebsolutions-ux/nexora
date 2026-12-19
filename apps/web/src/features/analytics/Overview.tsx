'use client'

import { Info } from 'lucide-react'
import type { AnalyticsReport, Granularity } from '@nexora/shared'
import { Badge, Delta, Panel, PanelHeader, Segmented, Stat, cn } from '@nexora/ui'
import { ChartFrame, InlineBar } from '@/components/charts'
import type { Formatters } from '@/lib/format'
import { EXPENSE_LABEL } from './labels'
import { MissingCosts } from './Findings'

type Row = { label: string; value: number | null; kind: 'start' | 'minus' | 'subtotal' | 'total'; note?: string }

/** Every step from sales to net profit, so the three figures can't be confused. */
function Breakdown({ r, fmt }: { r: AnalyticsReport; fmt: Formatters }) {
  const t = r.totals
  const part = r.completeness.missing.some((m) => m.key === 'product_cost')
  const rows: Row[] = [
    { label: 'Sales', value: t.sales, kind: 'start', note: 'with shipping and tax, without cancelled orders' },
    { label: 'Refunds and returns', value: -t.refunds, kind: 'minus' },
    { label: 'Tax', value: -t.tax, kind: 'minus' },
    { label: 'Net revenue', value: t.netRevenue, kind: 'subtotal' },
    { label: part ? 'Product costs (known ones)' : 'Product costs', value: -t.productCost, kind: 'minus' },
    { label: 'Gross profit', value: t.grossProfit, kind: 'subtotal' },
    { label: 'Shipping', value: t.shippingCost === null ? null : -t.shippingCost, kind: 'minus' },
    { label: 'Cash-on-delivery fees', value: -t.codFees, kind: 'minus' },
    { label: 'Payment fees', value: -t.paymentFees, kind: 'minus' },
    { label: 'Other costs per order', value: -t.otherCosts, kind: 'minus' },
    { label: 'Ads', value: t.adSpend === null ? null : -t.adSpend, kind: 'minus' },
    { label: 'Other expenses', value: -t.expenses, kind: 'minus', note: r.expenses.map((e) => `${EXPENSE_LABEL[e.category] ?? e.category} ${fmt.money(e.amount, { cents: false })}`).join(', ') },
    { label: 'Net profit', value: t.netProfit, kind: 'total' }
  ]
  const status = r.completeness.status
  const max = Math.max(t.sales, 1)
  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            From sales to net profit
            <Badge tone={status === 'complete' ? 'success' : 'warning'}>{status === 'complete' ? 'All costs known' : status === 'estimated' ? 'With assumptions' : 'Costs missing'}</Badge>
          </span>
        }
      />
      <dl className="border-t border-line px-4 py-2">
        {rows.map((x) => {
          const strong = x.kind !== 'minus' && x.kind !== 'start'
          const unknown = x.value === null
          return (
            <div key={x.label} className={cn('grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 py-1.5 sm:grid-cols-[240px_1fr_130px]', strong && 'border-t border-line', x.kind === 'total' && 'pt-2.5')}>
              <dt className={cn('min-w-0 text-[13px]', strong ? 'font-semibold text-fg' : 'text-fg-muted', x.kind === 'start' && 'text-fg')}>
                {x.label}
                {x.note ? <span className="block truncate text-2xs font-normal text-fg-subtle">{x.note}</span> : null}
              </dt>
              <dd className="order-3 col-span-2 sm:order-none sm:col-span-1">{unknown ? null : <InlineBar value={Math.abs(x.value ?? 0)} max={max} slot={x.kind === 'minus' ? 2 : 1} />}</dd>
              <dd className={cn('text-right text-[13px] tabular-nums', strong ? 'font-semibold' : 'text-fg-muted', x.kind === 'total' && 'text-[15px]', (x.value ?? 0) < 0 && strong && 'text-danger', unknown && 'font-normal text-fg-subtle')}>
                {unknown ? (x.kind === 'minus' ? 'not known' : 'not calculated') : x.kind === 'minus' ? (x.value ? `− ${fmt.money(Math.abs(x.value!), { cents: false })}` : fmt.money(0, { cents: false })) : fmt.money(x.value, { cents: false })}
              </dd>
            </div>
          )
        })}
      </dl>
      {t.netProfit === null && t.netProfitAtMost !== null ? (
        <p className="border-t border-line px-4 py-2.5 text-xs text-fg-muted">
          With the costs NEXORA knows, {fmt.money(t.netProfitAtMost, { cents: false })} would be left. The real net profit is that or less.
        </p>
      ) : null}
      {r.completeness.notes.length ? (
        <ul className="space-y-1 rounded-b-xl border-t border-line bg-subtle px-4 py-3">
          {r.completeness.notes.map((n) => (
            <li key={n} className="flex gap-2 text-xs text-fg-muted">
              <Info className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
              {n}
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  )
}

export function Overview({ r, fmt, granularity, onGranularity }: { r: AnalyticsReport; fmt: Formatters; granularity: Granularity; onGranularity: (g: Granularity) => void }) {
  const t = r.totals
  const p = r.previous
  const unknown = <span className="text-fg-subtle">—</span>
  const money = (n: number | null) => (n === null ? unknown : <span className={n < 0 ? 'text-danger' : undefined}>{fmt.money(n, { compact: true })}</span>)
  const profitKnown = r.series.some((s) => s.netProfit !== null)
  return (
    <>
      <MissingCosts items={r.completeness.missing} />
      <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4 [&>*]:bg-surface">
        <Stat label="Sales" value={money(t.sales)} delta={<Delta value={t.sales} previous={p.sales} />} hint="What customers were charged" />
        <Stat label="Net revenue" value={money(t.netRevenue)} delta={<Delta value={t.netRevenue} previous={p.netRevenue} />} hint="Sales after refunds and tax" />
        <Stat label="Gross profit" value={money(t.grossProfit)} delta={<Delta value={t.grossProfit} previous={p.grossProfit} />} hint={t.grossProfit === null ? 'Product costs are missing' : `${fmt.percent(t.grossMarginPct)} margin, after product costs`} />
        <Stat label="Net profit" value={money(t.netProfit)} delta={<Delta value={t.netProfit} previous={p.netProfit} />} hint={t.netProfit === null ? 'Not calculated: costs are missing' : `${fmt.percent(t.netMarginPct)} margin, after every cost`} />
      </Panel>
      <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4 [&>*]:bg-surface">
        <Stat label="Orders" value={fmt.number(t.orders)} delta={<Delta value={t.orders} previous={p.orders} />} hint={`${fmt.number(t.cancelled)} cancelled · ${fmt.number(t.returned)} returned`} />
        <Stat label="Average order" value={money(t.averageOrderValue)} delta={<Delta value={t.averageOrderValue} previous={p.averageOrderValue} />} hint="Sales divided by orders" />
        <Stat label="Ad spend" value={money(t.adSpend)} delta={<Delta value={t.adSpend} previous={p.adSpend} invert />} hint={r.sources.meta ? 'Reported by Meta' : 'No ad account connected'} />
        <Stat label="Return on ad spend" value={fmt.ratio(t.roas)} delta={<Delta value={t.roas} previous={p.roas} />} hint="Sales from ads ÷ ad spend" />
      </Panel>

      <ChartFrame
        title={profitKnown ? 'Net revenue, ad spend and net profit' : 'Net revenue and ad spend'}
        description={`${granularity === 'day' ? 'Per day' : granularity === 'week' ? 'Per week, starting Monday' : 'Per month'}${profitKnown ? '' : '. Net profit appears once the missing costs are added.'}`}
        data={r.series}
        x="period"
        kind="line"
        series={[
          { key: 'netRevenue', label: 'Net revenue', slot: 1 },
          ...(r.series.some((s) => s.adSpend !== null) ? [{ key: 'adSpend' as const, label: 'Ad spend', slot: 2 as const }] : []),
          ...(profitKnown ? [{ key: 'netProfit' as const, label: 'Net profit', slot: 3 as const }] : [])
        ]}
        formatValue={(n) => fmt.money(n)}
        formatTick={(n) => fmt.money(n, { compact: true, cents: false })}
        formatX={(d) => fmt.day(d)}
        actions={
          <Segmented
            size="sm"
            label="Group by"
            value={granularity}
            onChange={onGranularity}
            options={[
              { value: 'day', label: 'Day' },
              { value: 'week', label: 'Week' },
              { value: 'month', label: 'Month' }
            ]}
          />
        }
      />
      <div className="grid items-start gap-4 xl:grid-cols-[1fr_320px]">
        <Breakdown r={r} fmt={fmt} />
        <Panel>
          <PanelHeader title="Conversion" />
          <dl className="divide-y divide-line border-t border-line">
            {r.conversion.map((c) => (
              <div key={c.key} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5">
                <dt className="text-[13px] text-fg-muted">{c.label}</dt>
                <dd className={cn('text-[13px] tabular-nums', c.value === null ? 'shrink-0 text-fg-subtle' : 'font-semibold text-fg')}>{c.value === null ? 'Not available' : fmt.percent(c.value)}</dd>
                {c.reason ? <dd className="mt-0.5 basis-full text-2xs text-fg-subtle">{c.reason}</dd> : null}
              </div>
            ))}
          </dl>
        </Panel>
      </div>
    </>
  )
}
