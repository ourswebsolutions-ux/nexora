'use client'

import { Lightbulb, RefreshCw } from 'lucide-react'
import type { DateRange } from '@nexora/shared'
import { Button, EmptyState, Panel, Skeleton } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { AiText, Facts } from './Findings'

export function InsightsTab({ range }: { range: DateRange }) {
  const fmt = useFormat()
  const q = useApi('analytics.insights', {})
  const make = useApiMutation('analytics.generateInsights', { invalidates: ['analytics.insights'] })
  const r = q.data
  const other = r && (r.range.from !== range.from || r.range.to !== range.to)
  if (q.isError) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (q.isLoading) return <Skeleton className="h-72 rounded-xl" />
  const button = (
    <Button variant={r && !other ? 'secondary' : 'primary'} loading={make.isPending} onClick={() => make.mutate({ range })}>
      {!make.isPending ? <RefreshCw /> : null}
      {r ? (other ? 'Look at the chosen period' : 'Look again') : 'Look at this period'}
    </Button>
  )
  if (!r)
    return (
      <Panel>
        <EmptyState icon={<Lightbulb />} title="See what stands out" description="NEXORA goes through your sales, costs, ads, stock and messages of the chosen period, and AI suggests what you could do." action={button} />
      </Panel>
    )
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-fg-muted">
          {r.range.from === r.range.to ? fmt.day(r.range.from, 'long') : `${fmt.day(r.range.from, 'long')} – ${fmt.day(r.range.to, 'long')}`} · made {fmt.relative(r.createdAt)}
        </p>
        {button}
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Facts items={r.observations} />
        <AiText ai={r.ai} facts={r.observations} />
      </div>
    </div>
  )
}
