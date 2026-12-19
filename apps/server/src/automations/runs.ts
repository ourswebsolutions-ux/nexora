import type { Prisma } from '@nexora/db'
import { automationDef, type AutomationRun } from '@nexora/shared'

export const RUN_INCLUDE = { steps: { select: { status: true, inDoubt: true } } } satisfies Prisma.AutomationRunInclude
type RunRow = Prisma.AutomationRunGetPayload<{ include: typeof RUN_INCLUDE }>

/** A run as the History tab shows it. "pending" runs are waiting for a planned step. */
export function toRunApi(r: RunRow, now = Date.now()): AutomationRun {
  const input = (r.input ?? {}) as { title?: string }
  const waiting = r.status === 'pending'
  const status: AutomationRun['status'] = r.status === 'pending' ? (r.nextStepAt && r.nextStepAt.getTime() > now ? 'scheduled' : 'running') : r.status
  return {
    id: r.id,
    key: r.key,
    at: (r.finishedAt ?? r.startedAt ?? r.createdAt).toISOString(),
    status,
    summary: r.summary,
    detail: r.detail ?? r.error,
    title: input.title ?? automationDef(r.key)?.title ?? (r.workflowId ? 'Workflow' : r.key),
    canRetry: r.status === 'failed' && r.steps.some((s) => s.status === 'failed' && !s.inDoubt),
    canStop: waiting,
    nextAt: waiting ? (r.nextStepAt?.toISOString() ?? null) : null
  }
}
