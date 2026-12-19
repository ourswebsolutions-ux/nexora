'use client'

import Link from 'next/link'
import { CheckCircle2, TriangleAlert } from 'lucide-react'
import { Panel, PanelHeader, Skeleton, Stat, StatusDot, buttonClass } from '@nexora/ui'
import { ErrorState, Notice } from '@/components/common'
import { useApi } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { NextStep, RunActions } from './shared'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What is on, what ran, what waits and what needs the owner. Every number comes from real records. */
export function Overview() {
  const fmt = useFormat()
  const q = useApi('automations.overview', {}, { refetchInterval: 30_000 })
  const planned = useApi('automations.runs', { status: 'scheduled', key: null, page: 1, pageSize: 5 }, { refetchInterval: 30_000 })
  if (q.isError && !q.data) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />
  const o = q.data
  const paused = o.automations.paused + o.workflows.paused
  return (
    <div className="space-y-4">
      {!o.workerOnline ? (
        <Notice tone="danger">
          <strong className="font-medium">Automations aren’t running.</strong> Nothing is lost: planned steps continue when NEXORA’s background service is back.
        </Notice>
      ) : null}
      <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line md:grid-cols-4">
        <Stat className="bg-surface p-4" label="Switched on" value={fmt.number(o.automations.on + o.workflows.on)} hint={`${plural(o.automations.on, 'automation')}, ${plural(o.workflows.on, 'workflow')}${paused ? ` · ${paused} paused` : ''}`} />
        <Stat className="bg-surface p-4" label="Done, last 24 hours" value={fmt.number(o.last24h.succeeded)} hint={o.last24h.skipped ? `${o.last24h.skipped} skipped` : undefined} />
        <Stat className="bg-surface p-4" label="Failed, last 24 hours" value={fmt.number(o.last24h.failed)} />
        <Stat className="bg-surface p-4" label="Planned steps" value={fmt.number(o.scheduled)} hint="Waiting for their time" />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Needs a look" />
          {o.problems.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {o.problems.map((p, i) => (
                <li key={i} className="flex items-start gap-3 px-4 py-3">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{p.name}</p>
                    <p className="text-xs text-fg-muted">{p.message}</p>
                  </div>
                  <Link href="/settings/integrations/" className={buttonClass('secondary', 'sm')}>
                    Fix
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex items-center gap-2 border-t border-line px-4 py-3.5 text-[13px] text-fg-muted">
              <CheckCircle2 className="size-4 text-success" aria-hidden /> No problems found.
            </p>
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Recent failures" description="Last 7 days" actions={<Link href="/automations/?tab=history&status=failed" className="text-xs font-medium text-accent hover:underline">See all</Link>} />
          {o.recentFailures.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {o.recentFailures.map((r) => (
                <li key={r.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px]">{r.summary || r.title}</p>
                    {r.detail ? <p className="text-xs text-fg-muted">{r.detail}</p> : null}
                    <p className="mt-0.5 text-xs text-fg-subtle">
                      {r.title} · {fmt.relative(r.at)}
                    </p>
                  </div>
                  <RunActions run={r} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex items-center gap-2 border-t border-line px-4 py-3.5 text-[13px] text-fg-muted">
              <CheckCircle2 className="size-4 text-success" aria-hidden /> Nothing failed.
            </p>
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Coming up" actions={<Link href="/automations/?tab=history&status=scheduled" className="text-xs font-medium text-accent hover:underline">See all</Link>} />
          {planned.isError && !planned.data ? (
            <ErrorState error={planned.error} onRetry={() => planned.refetch()} />
          ) : !planned.data ? (
            <Skeleton className="m-4 h-20" />
          ) : planned.data.items.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {planned.data.items.map((r) => (
                <li key={r.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px]">{r.summary || r.title}</p>
                    <NextStep run={r} />
                  </div>
                  <RunActions run={r} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="border-t border-line px-4 py-3.5 text-[13px] text-fg-muted">Nothing is planned.</p>
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Background jobs" />
          <dl className="divide-y divide-line border-t border-line text-[13px]">
            <div className="flex items-center justify-between px-4 py-2.5">
              <dt className="text-fg-muted">Worker</dt>
              <dd className="flex items-center gap-2">
                <StatusDot tone={o.workerOnline ? 'success' : 'danger'} />
                {o.workerOnline ? 'Running' : 'Not running'}
              </dd>
            </div>
            {o.queue ? (
              (
                [
                  ['Waiting', o.queue.waiting],
                  ['Running now', o.queue.running],
                  ['Gave up after several tries', o.queue.failed]
                ] as const
              ).map(([label, n]) => (
                <div key={label} className="flex items-center justify-between px-4 py-2.5">
                  <dt className="text-fg-muted">{label}</dt>
                  <dd className="tabular-nums">{fmt.number(n)}</dd>
                </div>
              ))
            ) : (
              <div className="px-4 py-2.5 text-fg-muted">The queue can’t be reached right now.</div>
            )}
          </dl>
        </Panel>
      </div>
    </div>
  )
}
