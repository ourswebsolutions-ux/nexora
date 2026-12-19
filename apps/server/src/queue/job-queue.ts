import type { JobClassType } from 'sidequest'

/**
 * The only queue API the rest of NEXORA uses (§2.3.2). Nothing imports Sidequest directly except
 * the implementation in sidequest-queue.ts, so swapping the queue is a one-file change.
 *
 * Queues are separated by kind, each with its own concurrency, so a slow Meta sync never holds up
 * order confirmations.
 */
export const QUEUES = {
  messages: { concurrency: 5 },
  // Automation dispatch and steps (Phase 4).
  automations: { concurrency: 4 },
  shopify: { concurrency: 3 },
  meta: { concurrency: 2 },
  ai: { concurrency: 3 },
  reports: { concurrency: 1 },
  system: { concurrency: 1 }
} as const
export type QueueName = keyof typeof QUEUES

export interface EnqueueOptions {
  queue: QueueName
  /**
   * First layer of duplicate protection: while a job with the same class and arguments is waiting
   * or running, another enqueue is refused (database unique index). Use a period to also refuse
   * repeats within a fixed window. The second layer is runOnce() (idempotency.ts).
   */
  unique?: boolean | { period: 'second' | 'minute' | 'hour' | 'day' }
  maxAttempts?: number
  /** Milliseconds before the first attempt. */
  delayMs?: number
  timeoutMs?: number
}

export type EnqueueResult = { duplicate: false; id: number } | { duplicate: true }

export interface QueueStat {
  name: string
  waiting: number
  running: number
  failed: number
  completed: number
}

export interface JobQueue {
  enqueue<J extends JobClassType>(job: J, args: Parameters<InstanceType<J>['run']>, opts: EnqueueOptions): Promise<EnqueueResult>
  schedule<J extends JobClassType>(job: J, cron: string, args: Parameters<InstanceType<J>['run']>, opts: EnqueueOptions): Promise<void>
  cancel(id: number): Promise<void>
  stats(): Promise<QueueStat[]>
}

export const JOB_QUEUE = Symbol('JOB_QUEUE')

/** Retries: exponential backoff from 2 s, five attempts unless a job says otherwise. */
export const RETRY_DEFAULTS = { maxAttempts: 5, retryDelay: 2_000, backoffStrategy: 'exponential' as const }

/**
 * A queue handle that exists before the real queue starts (the worker builds its services first,
 * then starts Sidequest). Calls before `attach` fail like a missing queue.
 */
export class DeferredQueue implements JobQueue {
  private target: JobQueue | null = null
  attach(q: JobQueue): void {
    this.target = q
  }
  private get q(): JobQueue {
    if (!this.target) throw new Error('The job queue has not started yet.')
    return this.target
  }
  enqueue<J extends JobClassType>(job: J, args: Parameters<InstanceType<J>['run']>, opts: EnqueueOptions): Promise<EnqueueResult> {
    return this.q.enqueue(job, args, opts)
  }
  schedule<J extends JobClassType>(job: J, cron: string, args: Parameters<InstanceType<J>['run']>, opts: EnqueueOptions): Promise<void> {
    return this.q.schedule(job, cron, args, opts)
  }
  cancel(id: number): Promise<void> {
    return this.q.cancel(id)
  }
  stats(): Promise<QueueStat[]> {
    return this.target ? this.target.stats() : Promise.resolve([])
  }
}
