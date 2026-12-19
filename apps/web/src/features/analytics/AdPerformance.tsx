'use client'

import { Info } from 'lucide-react'
import type { AdMetrics, DateRange } from '@nexora/shared'
import { Delta, Panel, PanelHeader, Skeleton, Stat, TD, TH, THead, TR, Table, cn } from '@nexora/ui'
import { ChartFrame } from '@/components/charts'
import { ConnectPrompt, ErrorState, useConnected } from '@/components/common'
import { useApi } from '@/lib/api/hooks'
import { makeFormatters, useFormat } from '@/lib/format'

export function AdPerformance({ range }: { range: DateRange }) {
  const biz = useFormat()
  const connected = useConnected()
  const q = useApi('ads.insights', { range })
  const r = q.data
  if (q.isError && !r) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (!r || connected.loading) return <Skeleton className="h-72 rounded-xl" />
  if (!connected.has('meta_ads') && !r.campaigns.length) return <Panel><ConnectPrompt kinds={['meta_ads']} description="Spend, results and trends of every campaign, as reported by Meta." /></Panel>

  // Ad accounts can use another currency than the shop.
  const fmt = r.currency === biz.currency ? biz : makeFormatters(r.currency)
  const t = r.totals
  const p = r.previous
  const noValue = t.conversions > 0 && t.conversionValue === 0
  const tiles: { label: string; value: string; key: keyof AdMetrics; invert?: boolean; hint: string }[] = [
    { label: 'Spend', value: fmt.money(t.spend, { compact: true }), key: 'spend', invert: true, hint: 'What the ads cost' },
    { label: 'Purchases', value: fmt.number(t.conversions), key: 'conversions', hint: 'Counted by Meta' },
    { label: 'Cost per purchase', value: fmt.money(t.costPerConversion), key: 'costPerConversion', invert: true, hint: 'Spend ÷ purchases' },
    { label: 'Return on ad spend', value: noValue ? '—' : fmt.ratio(t.roas), key: 'roas', hint: noValue ? 'Meta sent no sales value' : `${fmt.money(t.conversionValue, { cents: false })} in sales` },
    { label: 'Impressions', value: fmt.number(t.impressions, { compact: true }), key: 'impressions', hint: 'Times an ad was shown' },
    { label: 'Reach', value: fmt.number(t.reach, { compact: true }), key: 'reach', hint: t.frequency === null ? 'People who saw an ad' : `People, seen ${t.frequency.toFixed(1)} times each` },
    { label: 'Clicks', value: fmt.number(t.clicks, { compact: true }), key: 'clicks', hint: `${fmt.percent(t.ctr, 2)} click rate (CTR)` },
    { label: 'Cost per click', value: fmt.money(t.cpc), key: 'cpc', invert: true, hint: `${fmt.money(t.cpm)} per 1,000 views (CPM)` }
  ]
  return (
    <div className={cn('space-y-4 transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      {r.unavailable.length ? (
        <ul className="space-y-1 rounded-xl border border-line bg-subtle px-4 py-3" aria-label="Figures Meta didn’t report">
          {r.unavailable.map((u) => (
            <li key={u.metric} className="flex gap-2 text-xs text-fg-muted">
              <Info className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
              <span>
                <span className="font-medium text-fg">{u.metric}:</span> {u.reason}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4 [&>*]:bg-surface">
        {tiles.map((x) => (
          <Stat key={x.label} label={x.label} value={x.value} delta={x.value === '—' ? null : <Delta value={t[x.key]} previous={p[x.key]} invert={x.invert} />} hint={x.hint} />
        ))}
      </Panel>
      <div className="grid gap-4 xl:grid-cols-2">
        <ChartFrame
          title={noValue ? 'Ad spend' : 'Ad spend and sales from ads'}
          description={`Per day, in ${r.currency}`}
          data={r.series}
          x="date"
          kind="line"
          series={[...(noValue ? [] : [{ key: 'conversionValue' as const, label: 'Sales from ads', slot: 1 as const }]), { key: 'spend', label: 'Ad spend', slot: 2 }]}
          formatValue={(n) => fmt.money(n)}
          formatTick={(n) => fmt.money(n, { compact: true, cents: false })}
          formatX={(d) => fmt.day(d)}
        />
        <ChartFrame title="Clicks" description="Per day" data={r.series} x="date" series={[{ key: 'clicks', label: 'Clicks', slot: 1 }]} formatValue={(n) => fmt.number(n)} formatTick={(n) => fmt.number(n, { compact: true })} formatX={(d) => fmt.day(d)} />
      </div>
      <Panel className="overflow-hidden">
        <PanelHeader title="Campaigns" description={`Compared with the same number of days before.${r.lastSyncAt ? ` Updated ${biz.relative(r.lastSyncAt)}.` : ''}`} />
        <div className="border-t border-line">
          <Table>
            <THead>
              <tr>
                <TH>Campaign</TH>
                <TH align="right">Spend</TH>
                <TH align="right">Impressions</TH>
                <TH align="right">Reach</TH>
                <TH align="right">CTR</TH>
                <TH align="right">CPC</TH>
                <TH align="right">CPM</TH>
                <TH align="right">Purchases</TH>
                <TH align="right">Cost each</TH>
                <TH align="right">Return</TH>
              </tr>
            </THead>
            <tbody>
              {r.campaigns.map((c) => (
                <TR key={c.id}>
                  <TD className="max-w-64 truncate font-medium text-fg">{c.name}</TD>
                  <TD align="right">
                    <span className="inline-flex items-center gap-1.5">
                      <Delta value={c.spend} previous={c.previousSpend} invert />
                      {fmt.money(c.spend, { cents: false })}
                    </span>
                  </TD>
                  <TD align="right">{fmt.number(c.impressions, { compact: true })}</TD>
                  <TD align="right">{fmt.number(c.reach, { compact: true })}</TD>
                  <TD align="right">{fmt.percent(c.ctr, 2)}</TD>
                  <TD align="right">{fmt.money(c.cpc)}</TD>
                  <TD align="right">{fmt.money(c.cpm)}</TD>
                  <TD align="right">{fmt.number(c.conversions)}</TD>
                  <TD align="right">{fmt.money(c.costPerConversion)}</TD>
                  <TD align="right">
                    {c.conversions > 0 && c.conversionValue === 0 ? (
                      '—'
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <Delta value={c.roas} previous={c.previousRoas} />
                        <span className={cn('font-medium', c.roas !== null && c.roas < 1 ? 'text-danger' : c.roas !== null && c.roas >= 3 ? 'text-success' : '')}>{fmt.ratio(c.roas)}</span>
                      </span>
                    )}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
          {!r.campaigns.length ? <p className="px-4 py-4 text-[13px] text-fg-muted">No campaign spent money in this period.</p> : null}
        </div>
      </Panel>
    </div>
  )
}
