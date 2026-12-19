import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import { PrismaService } from '../core/providers'
import { JOB_QUEUE, type JobQueue } from './job-queue'
import { WorkerRequestJob } from './jobs/worker-request-job'

export type WorkerRequestKind = 'wa_send' | 'wa_connect' | 'wa_remove'
export type WorkerHandler = (businessId: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>
export type WorkerAnswer =
  | { state: 'done'; result: Record<string, unknown> }
  /** Certainly never started. */
  | { state: 'not_started' }
  /** Started, but no answer came: it may have happened. */
  | { state: 'unknown' }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Work only the worker can do for the api: linked WhatsApp phones keep one open connection, and it
 * lives in the worker. The request is a database row, so the api always knows whether it was never
 * started (safe to say "not sent") or was cut off midway.
 */
@Injectable()
export class WorkerRequestsService {
  private readonly handlers = new Map<string, WorkerHandler>()

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue
  ) {}

  /** Worker side. */
  handle(kind: WorkerRequestKind, fn: WorkerHandler): void {
    this.handlers.set(kind, fn)
  }

  async run(id: string): Promise<{ status: string }> {
    const claimed = await this.db.workerRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'running' } })
    if (claimed.count !== 1) return { status: 'skipped' }
    const row = await this.db.workerRequest.findUniqueOrThrow({ where: { id } })
    const fn = this.handlers.get(row.kind)
    let status = 'done'
    let result: Record<string, unknown>
    try {
      if (!fn) throw new Error('not handled by this worker')
      result = await fn(row.businessId, row.payload as Record<string, unknown>)
    } catch (e) {
      status = 'failed'
      result = { error: e instanceof Error ? e.message.slice(0, 300) : 'failed' }
    }
    // Message texts aren't kept twice.
    await this.db.workerRequest.update({ where: { id }, data: { status, result: result as Prisma.InputJsonValue, payload: {}, finishedAt: new Date() } })
    return { status }
  }

  /** Api side: asks and waits. `waitMs` 0: only asks. */
  async ask(businessId: string, kind: WorkerRequestKind, payload: Record<string, unknown>, waitMs: number): Promise<WorkerAnswer> {
    const { id } = await this.db.workerRequest.create({ data: { businessId, kind, payload: payload as Prisma.InputJsonValue } })
    try {
      await this.queue.enqueue(WorkerRequestJob, [id], { queue: 'messages', maxAttempts: 1, timeoutMs: 60_000 })
    } catch {
      await this.db.workerRequest.update({ where: { id }, data: { status: 'expired', payload: {}, finishedAt: new Date() } })
      return { state: 'not_started' }
    }
    if (!waitMs) return { state: 'done', result: {} }
    for (const deadline = Date.now() + waitMs; Date.now() < deadline; ) {
      await sleep(200)
      const row = await this.db.workerRequest.findUnique({ where: { id }, select: { status: true, result: true } })
      if (row?.status === 'done') return { state: 'done', result: (row.result ?? {}) as Record<string, unknown> }
      if (row?.status === 'failed') return { state: 'unknown' }
    }
    // Withdrawn only if no worker picked it up; that and "never sent" are the same thing.
    const withdrawn = await this.db.workerRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'expired', payload: {}, finishedAt: new Date() } })
    return { state: withdrawn.count ? 'not_started' : 'unknown' }
  }
}
