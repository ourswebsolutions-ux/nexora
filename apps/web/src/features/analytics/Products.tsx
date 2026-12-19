'use client'

import Link from 'next/link'
import { Package } from 'lucide-react'
import type { AnalyticsReport } from '@nexora/shared'
import { Badge, EmptyState, Panel, PanelHeader, TD, TH, THead, TR, Table } from '@nexora/ui'
import { InlineBar } from '@/components/charts'
import type { Formatters } from '@/lib/format'

export function Products({ r, fmt }: { r: AnalyticsReport; fmt: Formatters }) {
  const max = Math.max(1, ...r.products.map((p) => p.sales))
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Products" description="Without refunds, shipping and tax." />
      {r.products.length ? (
        <div className="border-t border-line">
          <Table>
            <THead>
              <tr>
                <TH>Product</TH>
                <TH align="right">Sold</TH>
                <TH align="right">Sales</TH>
                <TH className="max-sm:hidden" />
                <TH align="right">Product cost</TH>
                <TH align="right">Left after cost</TH>
                <TH align="right">Margin</TH>
                <TH align="right">In stock</TH>
              </tr>
            </THead>
            <tbody>
              {r.products.map((p) => (
                <TR key={p.id}>
                  <TD className="max-w-60 truncate font-medium text-fg">{p.title}</TD>
                  <TD align="right">{fmt.number(p.units)}</TD>
                  <TD align="right">{fmt.money(p.sales, { cents: false })}</TD>
                  <TD className="w-32 max-sm:hidden">
                    <InlineBar value={p.sales} max={max} />
                  </TD>
                  <TD align="right">
                    {p.cost === null ? (
                      <Link href="/analytics/?tab=costs" className="text-accent hover:underline">
                        Add cost
                      </Link>
                    ) : (
                      fmt.money(p.cost, { cents: false })
                    )}
                  </TD>
                  <TD align="right">{fmt.money(p.profit, { cents: false })}</TD>
                  <TD align="right">{fmt.percent(p.marginPct)}</TD>
                  <TD align="right">{p.available === null ? '—' : p.available <= 5 ? <Badge tone="warning">{fmt.number(p.available)} left</Badge> : fmt.number(p.available)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <EmptyState compact icon={<Package />} title="Nothing sold in this period" description="Choose a longer period to see your products." />
      )}
    </Panel>
  )
}
