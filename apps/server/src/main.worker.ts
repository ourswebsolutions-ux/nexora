import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { nestLogger } from './app'
import { loadConfig } from './config/env'
import { logCrashes } from './core/crash'
import { createLogger, PrismaService } from './core/providers'
import { EventsService } from './events/events.service'
import { BaileysService } from './messaging/channels/baileys.service'
import { ServicesModule } from './modules'
import { DeferredQueue } from './queue/job-queue'
import { AutomationsTickJob, CleanupJob, HeartbeatJob, IntegrationsTickJob } from './queue/jobs'
import { setJobRuntime } from './queue/jobs/runtime'
import { jobsFilePath } from './queue/jobs-path'
import { SidequestQueue } from './queue/sidequest-queue'

/**
 * The worker: runs background jobs and schedules (no HTTP). Separate from the api so a crash or
 * a slow job never takes the dashboard down (§2). Automations run here (Phase 4).
 */
const config = loadConfig()
const log = createLogger(config)
logCrashes(log, 'worker')
if (!config.JOBS_DATABASE_URL) throw new Error('The worker needs JOBS_DATABASE_URL (the nexora_jobs database).')

// Services first (jobs need them), then the queue that runs the jobs.
const deferred = new DeferredQueue()
const ctx = await NestFactory.createApplicationContext(ServicesModule.register(config, log, deferred), { logger: nestLogger(log) })
setJobRuntime({ db: ctx.get(PrismaService), log, events: ctx.get(EventsService), get: (token) => ctx.get(token) })

const queue = await SidequestQueue.start({ url: config.JOBS_DATABASE_URL, runJobs: true, jobsFilePath: jobsFilePath(import.meta.url), logLevel: config.LOG_LEVEL, log })
deferred.attach(queue)

// Schedules: the uniqueness window makes each tick run once even with several workers.
await queue.schedule(HeartbeatJob, '* * * * *', [], { queue: 'system', unique: { period: 'minute' } })
await queue.schedule(CleanupJob, '17 * * * *', [], { queue: 'system', unique: { period: 'hour' } })
// Integration syncs that are due, and webhook events waiting for the queue.
await queue.schedule(IntegrationsTickJob, '* * * * *', [], { queue: 'system', unique: { period: 'minute' } })
// Automations: schedules, due steps, recovery after a restart.
await queue.schedule(AutomationsTickJob, '* * * * *', [], { queue: 'automations', unique: { period: 'minute' } })
// Report alive straight away rather than at the next minute.
await queue.enqueue(HeartbeatJob, [], { queue: 'system', unique: { period: 'minute' } })
// Linked WhatsApp phones: one connection per number, held here.
const phones = ctx.get(BaileysService)
await phones.start()
log.info('NEXORA worker running')

// Watchdog. The heartbeat job writes worker.heartbeat every minute through the queue. If the database
// answers but the heartbeat stops, the queue is stuck: exit, and Docker (or systemd) starts a fresh
// worker. The alive file is for the container health check. A database outage alone is not a reason.
const db = ctx.get(PrismaService)
const ALIVE_FILE = path.join(tmpdir(), 'nexora-worker.alive')
const STUCK_MS = 5 * 60_000
const startedAt = Date.now()
const watchdog = setInterval(() => {
  void (async () => {
    let beat: number
    try {
      const hb = await db.systemSetting.findUnique({ where: { key: 'worker.heartbeat' } })
      beat = new Date((hb?.value as { at?: string } | undefined)?.at ?? 0).getTime()
    } catch {
      return
    }
    if (Date.now() - beat < STUCK_MS) {
      await writeFile(ALIVE_FILE, new Date().toISOString()).catch(() => {})
    } else if (Date.now() - startedAt > STUCK_MS && !stopping) {
      log.fatal({ lastHeartbeat: beat ? new Date(beat).toISOString() : null }, 'worker heartbeat stopped although the database answers; exiting so it is restarted')
      process.exit(1)
    }
  })()
}, 60_000)
watchdog.unref()

let stopping = false
async function shutdown(signal: string): Promise<void> {
  if (stopping) return
  stopping = true
  log.info({ signal }, 'worker stopping')
  clearInterval(watchdog)
  try {
    await phones.stop()
    await SidequestQueue.stop()
    await ctx.close()
  } finally {
    process.exit(0)
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
