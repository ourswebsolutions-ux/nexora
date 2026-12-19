import { DuplicatedJobError, Sidequest, type JobClassType } from 'sidequest'
import type { Logger } from 'pino'
import { QUEUES, RETRY_DEFAULTS, type EnqueueOptions, type EnqueueResult, type JobQueue, type QueueStat } from './job-queue'

export interface SidequestOptions {
  /** mysql://…/nexora_jobs — Sidequest's own database, never the app database. */
  url: string
  /** Run jobs in this process (worker) or only enqueue (api). */
  runJobs: boolean
  /** Absolute path of the module exporting every job class (manual job resolution). */
  jobsFilePath: string
  logLevel: string
  log: Logger
}

/**
 * Sidequest on MySQL. Workers claim jobs with SELECT … FOR UPDATE SKIP LOCKED, so two workers never
 * take the same job; stale jobs from a crashed worker are released after a timeout.
 *
 * - fork: false and runner "inline": jobs run inside the worker process so they can reach live
 *   connections (Baileys sockets, Phase 3) and the Nest container. Timeouts are cooperative.
 * - manualJobResolution: job classes come from one explicit file, which keeps working when the
 *   server is bundled.
 */
export class SidequestQueue implements JobQueue {
  private constructor() {}

  static async start(o: SidequestOptions): Promise<SidequestQueue> {
    const common = {
      backend: { driver: '@sidequest/mysql-backend' as const, config: o.url },
      queues: Object.entries(QUEUES).map(([name, q]) => ({ name, concurrency: q.concurrency })),
      logger: { level: o.logLevel === 'silent' ? 'error' : o.logLevel, json: true },
      manualJobResolution: true,
      jobsFilePath: o.jobsFilePath,
      jobDefaults: { ...RETRY_DEFAULTS, timeout: 5 * 60_000 },
      gracefulShutdown: false
    }
    if (o.runJobs) {
      await Sidequest.start({
        ...common,
        fork: false,
        runner: 'inline',
        maxConcurrentJobs: 20,
        releaseStaleJobsIntervalMin: 5,
        releaseStaleJobsMaxStaleMs: 15 * 60_000,
        cleanupFinishedJobsIntervalMin: 60,
        cleanupFinishedJobsOlderThan: 30 * 86_400_000,
        jobPollingInterval: 250,
        dashboard: { enabled: false }
      })
    } else {
      // Enqueue-only: the api never runs jobs and never migrates the queue schema.
      await Sidequest.configure({ ...common, skipMigration: true })
    }
    o.log.info({ runJobs: o.runJobs }, 'job queue ready')
    return new SidequestQueue()
  }

  async enqueue<J extends JobClassType>(job: J, args: Parameters<InstanceType<J>['run']>, opts: EnqueueOptions): Promise<EnqueueResult> {
    let b = Sidequest.build(job).queue(opts.queue)
    if (opts.unique) b = b.unique(opts.unique === true ? { withArgs: true } : { withArgs: true, period: opts.unique.period })
    if (opts.maxAttempts) b = b.maxAttempts(opts.maxAttempts)
    if (opts.timeoutMs) b = b.timeout(opts.timeoutMs)
    if (opts.delayMs) b = b.availableAt(new Date(Date.now() + opts.delayMs))
    try {
      const data = await b.enqueue(...args)
      return { duplicate: false, id: data.id }
    } catch (e) {
      if (e instanceof DuplicatedJobError) return { duplicate: true }
      throw e
    }
  }

  async schedule<J extends JobClassType>(job: J, cron: string, args: Parameters<InstanceType<J>['run']>, opts: EnqueueOptions): Promise<void> {
    let b = Sidequest.build(job).queue(opts.queue)
    if (opts.unique) b = b.unique(opts.unique === true ? { withArgs: true } : { withArgs: true, period: opts.unique.period })
    await b.schedule(cron, ...args)
  }

  async cancel(id: number): Promise<void> {
    await Sidequest.job.cancel(id)
  }

  async stats(): Promise<QueueStat[]> {
    const backend = Sidequest.getBackend()
    if (!backend) return []
    const counts = await backend.countJobsByQueues()
    return Object.keys(QUEUES).map((name) => {
      const c = counts[name]
      return { name, waiting: (c?.waiting ?? 0) + (c?.claimed ?? 0), running: c?.running ?? 0, failed: c?.failed ?? 0, completed: c?.completed ?? 0 }
    })
  }

  static async stop(): Promise<void> {
    await Sidequest.stop()
  }
}

/** Used when JOBS_DATABASE_URL isn't configured (api in a minimal setup): reports no queues. */
export class NoQueue implements JobQueue {
  enqueue(): Promise<EnqueueResult> {
    return Promise.reject(new Error('The job queue is not configured (JOBS_DATABASE_URL).'))
  }
  schedule(): Promise<void> {
    return Promise.reject(new Error('The job queue is not configured (JOBS_DATABASE_URL).'))
  }
  cancel(): Promise<void> {
    return Promise.resolve()
  }
  stats(): Promise<QueueStat[]> {
    return Promise.resolve([])
  }
}
