import { createApiApp } from './app'
import { loadConfig } from './config/env'
import { logCrashes } from './core/crash'
import { createLogger } from './core/providers'
import { LiveHub } from './events/live-hub'
import { WhatsAppAccountsService } from './messaging/channels/whatsapp-accounts.service'
import { NoQueue, SidequestQueue } from './queue/sidequest-queue'
import { jobsFilePath } from './queue/jobs-path'

const config = loadConfig()
const log = createLogger(config)
logCrashes(log, 'api')

const queue = config.JOBS_DATABASE_URL
  ? await SidequestQueue.start({ url: config.JOBS_DATABASE_URL, runJobs: false, jobsFilePath: jobsFilePath(import.meta.url), logLevel: config.LOG_LEVEL, log })
  : new NoQueue()

const app = await createApiApp(config, log, queue)
// Linked phones are connected in the worker; from here, sending means asking it.
app.get(WhatsAppAccountsService).registerRemote()
app.get(LiveHub).attach(app.getHttpServer())
await app.listen(config.PORT, config.HOST)
log.info({ host: config.HOST, port: config.PORT, docs: config.apiDocs ? '/api/docs/' : 'off' }, 'NEXORA api listening')

// Stopping (docker stop, deploys): Nest's shutdown hooks (app.ts) stop taking requests, let running
// ones finish, and close live updates and the database. The deadline keeps a hung request from
// holding the process past Docker's 10-second grace period.
const STOP_DEADLINE_MS = 8_000
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    log.info({ signal }, 'api stopping')
    setTimeout(() => {
      log.warn({ afterMs: STOP_DEADLINE_MS }, 'api stop took too long; exiting')
      process.exit(1)
    }, STOP_DEADLINE_MS).unref()
  })
}
