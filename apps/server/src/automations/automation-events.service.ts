import { createHash } from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { Logger } from 'pino'
import { LOGGER, PrismaService } from '../core/providers'
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue'
import { AutomationDispatchJob } from '../queue/jobs/automation-jobs'
import type { EngineEventType } from './types'

export interface NewEvent {
  type: EngineEventType
  subjectId?: string | null
  /** Same key, same event: a repeated webhook or sync never starts automations twice. */
  dedupeKey: string
  payload?: Record<string, unknown>
  occurredAt?: Date
  depth?: number
}

/** Keys longer than the column are hashed (still unique, still stable). */
export function fitKey(key: string, max = 191): string {
  return key.length <= max ? key : `${key.slice(0, max - 41)}#${createHash('sha1').update(key).digest('hex')}`
}

/**
 * The automation outbox. Events are written in the same transaction as the change that caused
 * them (a new order, a stock drop), so an event exists exactly when the change does. Dispatch jobs
 * are queued after the commit; the worker's tick picks up any event whose job never arrived.
 */
@Injectable()
export class AutomationEventsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async emit(businessId: string, events: NewEvent[], tx?: Prisma.TransactionClient): Promise<number> {
    if (!events.length) return 0
    const now = new Date()
    const r = await (tx ?? this.db).automationEvent.createMany({
      data: events.map((e) => ({
        businessId,
        type: e.type,
        subjectId: e.subjectId ?? null,
        dedupeKey: fitKey(e.dedupeKey),
        payload: (e.payload ?? {}) as Prisma.InputJsonValue,
        depth: e.depth ?? 0,
        occurredAt: e.occurredAt ?? now
      })),
      skipDuplicates: true
    })
    return r.count
  }

  /** After the commit: queue dispatch for this business's new events. Never throws (the tick catches up). */
  async kick(businessId: string): Promise<void> {
    try {
      const pending = await this.db.automationEvent.findMany({ where: { businessId, status: 'pending', createdAt: { gte: new Date(Date.now() - 10 * 60_000) } }, select: { id: true }, take: 200 })
      for (const e of pending) await this.queue.enqueue(AutomationDispatchJob, [e.id], { queue: 'automations', unique: true, maxAttempts: 5 })
    } catch (err) {
      this.log.debug({ err: String(err) }, 'automation dispatch not queued now; the worker tick will pick it up')
    }
  }

  /** Emit outside a transaction, then queue dispatch. */
  async emitNow(businessId: string, events: NewEvent[]): Promise<number> {
    const n = await this.emit(businessId, events)
    if (n) await this.kick(businessId)
    return n
  }
}
