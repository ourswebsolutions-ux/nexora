import { isUniqueViolation, type Prisma, type PrismaClient } from '@nexora/db'

export interface RunOnceInput {
  businessId: string
  /** Automation catalog key (or "system.*"). */
  key: string
  /** Stable for one real-world action, e.g. "confirm:<orderId>:1". */
  idempotencyKey: string
  summary: string
  input?: Prisma.InputJsonValue
}

export type RunOnceResult<T> =
  | { status: 'done'; output: T }
  /** Already succeeded earlier: the action is not repeated. */
  | { status: 'already_done' }
  /** Another attempt is in progress — or crashed mid-action, so whether it happened is unknown. */
  | { status: 'in_doubt' }

/**
 * Second layer of duplicate protection (§2.3.2). The AutomationRun row with a UNIQUE
 * (businessId, idempotencyKey) is written BEFORE the external call, so a job that is retried —
 * after a crash, a timeout, or a duplicate enqueue — can never perform the same action twice.
 *
 * - First call: inserts the row as "running", performs the effect, marks it succeeded/failed.
 * - Later calls: succeeded → already_done; running → in_doubt (never re-run blindly);
 *   failed → claimed atomically and retried. An effect must only throw when it is sure the action
 *   did NOT happen; if unsure it must return normally and report it.
 */
export async function runOnce<T extends Prisma.InputJsonValue | null>(db: PrismaClient, r: RunOnceInput, effect: () => Promise<T>): Promise<RunOnceResult<T>> {
  const now = new Date()
  let id: string
  try {
    const row = await db.automationRun.create({
      data: { businessId: r.businessId, key: r.key, idempotencyKey: r.idempotencyKey, summary: r.summary.slice(0, 255), input: r.input, status: 'running', attempts: 1, startedAt: now }
    })
    id = row.id
  } catch (e) {
    if (!isUniqueViolation(e)) throw e
    const existing = await db.automationRun.findUnique({ where: { businessId_idempotencyKey: { businessId: r.businessId, idempotencyKey: r.idempotencyKey } } })
    if (!existing) return { status: 'in_doubt' }
    if (existing.status === 'succeeded' || existing.status === 'skipped') return { status: 'already_done' }
    if (existing.status !== 'failed') return { status: 'in_doubt' }
    // Retry a known failure — only one caller can win this update.
    const claimed = await db.automationRun.updateMany({ where: { id: existing.id, status: 'failed' }, data: { status: 'running', attempts: { increment: 1 }, startedAt: now, error: null } })
    if (claimed.count !== 1) return { status: 'in_doubt' }
    id = existing.id
  }
  try {
    const output = await effect()
    await db.automationRun.update({ where: { id }, data: { status: 'succeeded', output: output ?? undefined, finishedAt: new Date() } })
    return { status: 'done', output }
  } catch (err) {
    await db.automationRun.update({ where: { id }, data: { status: 'failed', error: err instanceof Error ? err.message.slice(0, 2000) : String(err), finishedAt: new Date() } })
    throw err
  }
}
