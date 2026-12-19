import { hostname } from 'node:os'
import { Job } from 'sidequest'
import { META_SYNC_MINUTES, MetaAdsService } from '../../integrations/meta/meta-ads.service'
import { ProviderError } from '../../integrations/provider-http'
import { POLL_MINUTES, RECONCILE_MINUTES, ShopifyService, type ShopifyMeta } from '../../integrations/shopify/shopify.service'
import { WebhookEventsService } from '../../integrations/webhooks/webhook-events.service'
import { JOB_QUEUE, type JobQueue } from '../job-queue'
import { jobRuntime } from './runtime'

export { AutomationDispatchJob, AutomationStepJob, AutomationsTickJob } from './automation-jobs'
export { WorkerRequestJob } from './worker-request-job'

/**
 * Every job class the worker can run (Sidequest manual job resolution loads this file).
 * System jobs, integration jobs (Phase 3) and automation jobs (Phase 4, automation-jobs.ts).
 */

/** Tells the api the worker is alive (system.status). */
export class HeartbeatJob extends Job {
  async run(): Promise<{ at: string }> {
    const { db } = jobRuntime()
    const at = new Date().toISOString()
    const value = { at, host: hostname(), pid: process.pid }
    await db.systemSetting.upsert({ where: { key: 'worker.heartbeat' }, create: { key: 'worker.heartbeat', value }, update: { value } })
    return { at }
  }
}

/**
 * Removes expired sessions, used reset links, old rate-limit windows, delivered events, old
 * integration history and old automation history (runs 90 days, events 45 days).
 */
export class CleanupJob extends Job {
  async run(): Promise<Record<string, number>> {
    const { db } = jobRuntime()
    const day = 86_400_000
    const now = Date.now()
    // Finished runs older than 90 days (their steps go with them).
    const runs = await db.automationRun.deleteMany({ where: { status: { notIn: ['pending', 'running'] }, createdAt: { lt: new Date(now - 90 * day) } } })
    // Steps can wait up to 30 days and read their event when they run, so events are kept 45.
    const automationEvents = await db.automationEvent.deleteMany({ where: { status: { not: 'pending' }, createdAt: { lt: new Date(now - 45 * day) } } })
    // Requests from the api to the worker: finished, or never picked up.
    await db.workerRequest.deleteMany({ where: { createdAt: { lt: new Date(now - day) } } })
    // AI usage is kept 13 months, so a month can be compared with the same month last year.
    await db.report.deleteMany({ where: { kind: 'daily', createdBy: 'schedule', createdAt: { lt: new Date(now - 400 * day) } } })
    await db.aiUsage.deleteMany({ where: { createdAt: { lt: new Date(now - 400 * day) } } })
    const [sessions, resets, buckets, events, logs, webhooks] = await Promise.all([
      db.session.deleteMany({ where: { OR: [{ expiresAt: { lt: new Date(now - day) } }, { revokedAt: { lt: new Date(now - 30 * day) } }] } }),
      db.passwordResetToken.deleteMany({ where: { expiresAt: { lt: new Date(now - day) } } }),
      db.rateLimitBucket.deleteMany({ where: { windowStart: { lt: new Date(now - day) } } }),
      db.domainEvent.deleteMany({ where: { createdAt: { lt: new Date(now - 7 * day) } } }),
      db.integrationLog.deleteMany({ where: { at: { lt: new Date(now - 30 * day) } } }),
      // Handled webhook events are kept 30 days as history; failed ones 90 days for investigation.
      db.webhookEvent.deleteMany({
        where: { OR: [{ status: { in: ['processed', 'ignored'] }, receivedAt: { lt: new Date(now - 30 * day) } }, { receivedAt: { lt: new Date(now - 90 * day) } }] }
      })
    ])
    return { sessions: sessions.count, resets: resets.count, buckets: buckets.count, events: events.count, logs: logs.count, webhooks: webhooks.count, runs: runs.count, automationEvents: automationEvents.count }
  }
}

/* ---------------------------------------------------------- integrations ---- */

/** Brings Shopify orders and products up to date for one business. */
export class ShopifySyncJob extends Job {
  async run(businessId: string, mode: 'full' | 'recent'): Promise<Record<string, unknown>> {
    const { get } = jobRuntime()
    try {
      return await get(ShopifyService).sync(businessId, { full: mode === 'full' })
    } catch (e) {
      // Problems that retrying can't fix (refused key, missing permission) are recorded on the
      // integration for the owner; only temporary failures are retried.
      if (e instanceof ProviderError && !e.retryable) return { error: e.userMessage }
      throw e
    }
  }
}

/** Brings Meta Ads campaigns and daily results up to date for one business. */
export class MetaSyncJob extends Job {
  async run(businessId: string, mode: 'full' | 'recent'): Promise<Record<string, unknown>> {
    const { get } = jobRuntime()
    try {
      return await get(MetaAdsService).sync(businessId, { full: mode === 'full' })
    } catch (e) {
      if (e instanceof ProviderError && !e.retryable) return { error: e.userMessage }
      throw e
    }
  }
}

/** Processes one stored webhook event (Shopify updates, messages from Meta). */
export class WebhookJob extends Job {
  async run(eventId: string): Promise<{ status: string }> {
    return jobRuntime().get(WebhookEventsService).process(eventId)
  }
}

/**
 * Every minute: starts Shopify syncs that are due (every 5 minutes without webhooks, every 30
 * as a safety net with them), Meta Ads syncs (every 15 minutes) and re-queues webhook events the
 * queue never received.
 */
export class IntegrationsTickJob extends Job {
  async run(): Promise<{ syncs: number; requeued: number }> {
    const { db, get } = jobRuntime()
    const queue = get<JobQueue>(JOB_QUEUE)
    const now = Date.now()
    let syncs = 0
    const rows = await db.integration.findMany({ where: { kind: 'shopify', status: 'connected', enabled: true }, select: { businessId: true, lastSyncAt: true, meta: true } })
    for (const r of rows) {
      const viaWebhooks = (r.meta as ShopifyMeta | null)?.webhooks?.mode === 'webhooks'
      const everyMs = (viaWebhooks ? RECONCILE_MINUTES : POLL_MINUTES) * 60_000 - 30_000
      if (r.lastSyncAt && now - r.lastSyncAt.getTime() < everyMs) continue
      const res = await queue.enqueue(ShopifySyncJob, [r.businessId, 'recent'], { queue: 'shopify', unique: true, timeoutMs: 15 * 60_000 })
      if (!res.duplicate) syncs++
    }
    const metaRows = await db.integration.findMany({ where: { kind: 'meta_ads', status: 'connected', enabled: true }, select: { businessId: true, lastSyncAt: true } })
    for (const r of metaRows) {
      if (r.lastSyncAt && now - r.lastSyncAt.getTime() < META_SYNC_MINUTES * 60_000 - 30_000) continue
      const res = await queue.enqueue(MetaSyncJob, [r.businessId, 'recent'], { queue: 'meta', unique: true, timeoutMs: 15 * 60_000 })
      if (!res.duplicate) syncs++
    }
    let requeued = 0
    for (const ev of await get(WebhookEventsService).pending(2 * 60_000)) {
      const res = await queue.enqueue(WebhookJob, [ev.id], { queue: 'shopify', unique: true, maxAttempts: 5 })
      if (!res.duplicate) requeued++
    }
    return { syncs, requeued }
  }
}
