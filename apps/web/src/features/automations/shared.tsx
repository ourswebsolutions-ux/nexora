'use client'

import { AlertCircle, Ban, CheckCircle2, Clock, Loader2, MinusCircle } from 'lucide-react'
import type { AutomationRun, AutomationTestResult, EndpointId, RunStatus } from '@nexora/shared'
import { Button, Dialog, Skeleton } from '@nexora/ui'
import { errorMessage } from '@/lib/api/types'
import { useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'

/** Everything that changes when an automation, a workflow or a run changes. */
export const AUTOMATION_DATA: EndpointId[] = ['automations.list', 'automations.overview', 'automations.runs', 'workflows.list', 'dashboard.summary']

export const RUN_STATUS: Record<RunStatus, { icon: React.ReactNode; label: string }> = {
  scheduled: { icon: <Clock className="size-4 text-info" />, label: 'Planned' },
  running: { icon: <Loader2 className="size-4 text-info" />, label: 'In progress' },
  succeeded: { icon: <CheckCircle2 className="size-4 text-success" />, label: 'Done' },
  failed: { icon: <AlertCircle className="size-4 text-danger" />, label: 'Failed' },
  skipped: { icon: <MinusCircle className="size-4 text-fg-subtle" />, label: 'Skipped' },
  waiting_approval: { icon: <Clock className="size-4 text-warning" />, label: 'Waiting for you' },
  cancelled: { icon: <Ban className="size-4 text-fg-subtle" />, label: 'Cancelled' }
}

/** Retry a failed run (only when its action certainly didn't happen) or stop a planned one. */
export function RunActions({ run }: { run: AutomationRun }) {
  const retry = useApiMutation('automations.retryRun', { invalidates: AUTOMATION_DATA, success: 'Trying again now' })
  const stop = useApiMutation('automations.stopRun', { invalidates: AUTOMATION_DATA, success: 'Stopped. Nothing more will be sent for this one.' })
  if (run.canRetry)
    return (
      <Button size="sm" onClick={() => retry.mutate({ id: run.id })} loading={retry.isPending}>
        Try again
      </Button>
    )
  if (run.canStop)
    return (
      <Button size="sm" variant="ghost" onClick={() => stop.mutate({ id: run.id })} loading={stop.isPending}>
        Stop
      </Button>
    )
  return null
}

export function NextStep({ run }: { run: AutomationRun }) {
  const fmt = useFormat()
  return run.nextAt ? <p className="text-xs text-info">Next step: {fmt.dateTime(run.nextAt)}</p> : null
}

/** What a test found: the real record it used and what would happen, step by step. */
export function TestDialog({ title, open, onOpenChange, result, error, loading }: { title: string; open: boolean; onOpenChange: (o: boolean) => void; result: AutomationTestResult | undefined; error: unknown; loading: boolean }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Test: ${title}`} description="Uses your latest real data. Nothing is sent or changed.">
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-16" />
        </div>
      ) : error ? (
        <p className="text-[13px] text-danger" role="alert">
          {errorMessage(error)}
        </p>
      ) : result ? (
        <div className="space-y-3" role="status">
          <p className="text-[13px] text-fg">{result.summary}</p>
          {result.steps.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {result.steps.map((s, i) => (
                <li key={i} className="flex gap-2.5 px-3 py-2.5 text-[13px]">
                  {s.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="OK" /> : <MinusCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Wouldn’t happen" />}
                  <span className="min-w-0 whitespace-pre-wrap break-words">{s.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}
