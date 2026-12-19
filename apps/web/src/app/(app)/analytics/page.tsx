'use client'

import { Suspense, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, Download, FileSpreadsheet, FileText } from 'lucide-react'
import type { Granularity } from '@nexora/shared'
import { Button, Menu, MenuContent, MenuItem, MenuTrigger, PageHeader, Panel, Skeleton, Tabs, buttonClass, cn } from '@nexora/ui'
import { toast } from 'sonner'
import { Page } from '@/components/shell/AppShell'
import { ConnectPrompt, ErrorState, useConnected } from '@/components/common'
import { RangePicker, initialRange, type RangeValue } from '@/components/RangePicker'
import { AdPerformance } from '@/features/analytics/AdPerformance'
import { Costs } from '@/features/analytics/Costs'
import { InsightsTab } from '@/features/analytics/InsightsTab'
import { Overview } from '@/features/analytics/Overview'
import { Products } from '@/features/analytics/Products'
import { call } from '@/lib/api/client'
import { useApi } from '@/lib/api/hooks'
import { errorMessage } from '@/lib/api/types'
import { download } from '@/lib/download'
import { useFormat } from '@/lib/format'
import { defaultGranularity } from '@/lib/range'
import { useUrlState } from '@/lib/url-state'

const TABS = [
  { value: 'overview', label: 'Profit' },
  { value: 'products', label: 'Products' },
  { value: 'ads', label: 'Ads' },
  { value: 'insights', label: 'Insights' },
  { value: 'costs', label: 'Costs' }
] as const
type Tab = (typeof TABS)[number]['value']

function AnalyticsView() {
  const fmt = useFormat()
  const url = useUrlState()
  const connected = useConnected()
  const tab: Tab = TABS.find((t) => t.value === url.get('tab'))?.value ?? 'overview'
  const [range, setRange] = useState<RangeValue>(() => initialRange('30d'))
  const [granularity, setGranularity] = useState<Granularity>(() => defaultGranularity(range.range))
  const [exporting, setExporting] = useState(false)
  const needsReport = tab === 'overview' || tab === 'products'
  const q = useApi('analytics.report', { range: range.range, granularity }, { enabled: needsReport })
  const r = q.data

  const doExport = async (format: 'csv' | 'pdf') => {
    setExporting(true)
    try {
      download(await call('analytics.export', { range: range.range, format }), `nexora-analytics-${range.range.from}-to-${range.range.to}.${format}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setExporting(false)
    }
  }

  const noStore = !connected.loading && !connected.has('shopify') && r && r.totals.orders === 0

  return (
    <Page>
      <PageHeader
        title="Analytics"
        actions={
          tab === 'costs' ? null : (
            <>
              <RangePicker value={range} onChange={(v) => (setRange(v), setGranularity(defaultGranularity(v.range)))} />
              <Menu>
                <MenuTrigger asChild>
                  <Button loading={exporting}>
                    {!exporting ? <Download /> : null}
                    Export
                    <ChevronDown className="text-fg-subtle" />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem icon={<FileSpreadsheet />} onSelect={() => doExport('csv')}>
                    Spreadsheet (CSV)
                  </MenuItem>
                  <MenuItem icon={<FileText />} onSelect={() => doExport('pdf')}>
                    Document (PDF)
                  </MenuItem>
                </MenuContent>
              </Menu>
            </>
          )
        }
      />
      <Tabs
        className="mt-5"
        label="Section"
        value={tab}
        onChange={(t: Tab) => url.set({ tab: t === 'overview' ? null : t })}
        options={TABS}
        actions={
          <Link href="/reports/" className={buttonClass('ghost', 'sm', 'hidden sm:inline-flex')}>
            Saved reports
          </Link>
        }
      />

      <div className="mt-4">
        {tab === 'costs' ? (
          <Costs />
        ) : tab === 'ads' ? (
          <AdPerformance range={range.range} />
        ) : tab === 'insights' ? (
          <InsightsTab range={range.range} />
        ) : q.isError && !r ? (
          <Panel>
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </Panel>
        ) : !r ? (
          <div className="space-y-4">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-72 rounded-xl" />
          </div>
        ) : noStore ? (
          <Panel>
            <ConnectPrompt kinds={['shopify']} description="Profit is calculated from your orders, product costs and ad spend." />
          </Panel>
        ) : (
          <div className={cn('space-y-4 transition-opacity', q.isPlaceholderData && 'opacity-60')}>{tab === 'overview' ? <Overview r={r} fmt={fmt} granularity={granularity} onGranularity={setGranularity} /> : <Products r={r} fmt={fmt} />}</div>
        )}
      </div>
    </Page>
  )
}

export default function AnalyticsPage() {
  return (
    <Suspense>
      <AnalyticsView />
    </Suspense>
  )
}
