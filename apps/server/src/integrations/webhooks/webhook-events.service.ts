import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation, type Prisma } from '@nexora/db'
import type { Logger } from 'pino'
import { LOGGER, PrismaService } from '../../core/providers'
import type { IntegrationKind } from '@nexora/shared'
import { isMetaChannel, MetaMessagingService } from '../../messaging/channels/meta-messaging.service'
import { IntegrationLogService } from '../integration-log.service'
import { ProviderError } from '../provider-http'
import { ShopifyService } from '../shopify/shopify.service'

export interface IncomingEvent {
  provider: 'shopify' | 'meta'
  businessId: string
  topic: string
  /** Provider delivery id: a second delivery with the same key is a duplicate. */
  dedupeKey: string
  payload: Prisma.InputJsonValue
}

/** Attempts after which a failing event stays failed (visible in the history) instead of retrying. */
export const MAX_WEBHOOK_ATTEMPTS = 5

/**
 * Webhook events: stored once (unique provider + delivery id), then processed by a queue job.
 * Storing first means a delivery is never lost if processing fails, and a repeated delivery is
 * acknowledged without being processed again.
 */
@Injectable()
export class WebhookEventsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ShopifyService) private readonly shopify: ShopifyService,
    @Inject(MetaMessagingService) private readonly metaMessaging: MetaMessagingService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async accept(e: IncomingEvent): Promise<{ id: string; duplicate: boolean }> {
    try {
      const row = await this.db.webhookEvent.create({ data: { provider: e.provider, businessId: e.businessId, topic: e.topic.slice(0, 64), dedupeKey: e.dedupeKey.slice(0, 191), payload: e.payload } })
      return { id: row.id, duplicate: false }
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      const row = await this.db.webhookEvent.findUnique({ where: { provider_dedupeKey: { provider: e.provider, dedupeKey: e.dedupeKey.slice(0, 191) } }, select: { id: true } })
      return { id: row?.id ?? '', duplicate: true }
    }
  }

  /**
   * Processes one stored event. Returns normally when done, ignored, or permanently failed; throws
   * only for temporary failures, so the queue retries with backoff.
   */
  async process(eventId: string): Promise<{ status: string }> {
    const claimed = await this.db.webhookEvent.updateMany({ where: { id: eventId, status: { in: ['received', 'failed'] }, attempts: { lt: MAX_WEBHOOK_ATTEMPTS } }, data: { attempts: { increment: 1 } } })
    if (claimed.count !== 1) return { status: 'skipped' }
    const ev = await this.db.webhookEvent.findUniqueOrThrow({ where: { id: eventId } })
    if (!ev.businessId) return this.finish(eventId, 'ignored', null)
    const started = Date.now()
    const kind: IntegrationKind = ev.provider === 'shopify' ? 'shopify' : isMetaChannel(ev.topic) ? ev.topic : 'meta_ads'
    const what = ev.provider === 'shopify' ? ev.topic : 'a message event'
    try {
      let result: 'processed' | 'ignored' = 'ignored'
      if (ev.provider === 'shopify') result = await this.shopify.applyWebhook(ev.businessId, ev.topic, (ev.payload as { body?: Record<string, unknown> }).body ?? {})
      else if (isMetaChannel(ev.topic)) result = await this.metaMessaging.applyWebhook(ev.businessId, ev.topic, (ev.payload as { entry?: Record<string, unknown> }).entry ?? {})
      void this.logs.record(ev.businessId, kind, {
        action: 'webhook.processed',
        ok: true,
        durationMs: Date.now() - started,
        message: `${result === 'processed' ? 'Applied' : 'Skipped'} ${what}`
      })
      return this.finish(eventId, result, null, ev.provider === 'meta')
    } catch (e) {
      const temporary = e instanceof ProviderError ? e.retryable : true
      const message = e instanceof ProviderError ? e.userMessage : e instanceof Error ? e.message : String(e)
      await this.db.webhookEvent.update({ where: { id: eventId }, data: { status: 'failed', error: message.slice(0, 1000) } })
      void this.logs.record(ev.businessId, kind, { action: 'webhook.failed', ok: false, durationMs: Date.now() - started, message: `${what}: ${message}` })
      if (temporary && ev.attempts + 1 < MAX_WEBHOOK_ATTEMPTS) throw e
      this.log.warn({ eventId, topic: ev.topic, err: message }, 'webhook event failed permanently')
      return { status: 'failed' }
    }
  }

  private async finish(id: string, status: 'processed' | 'ignored', error: string | null, forget = false): Promise<{ status: string }> {
    // Customer messages live in the inbox; a second copy isn't kept here.
    await this.db.webhookEvent.update({ where: { id }, data: { status, error, processedAt: new Date(), ...(forget ? { payload: {} } : {}) } })
    return { status }
  }

  /** Events stored but never queued (the queue was down) or interrupted mid-way: re-queued by the scheduler. */
  pending(olderThanMs: number): Promise<{ id: string }[]> {
    return this.db.webhookEvent.findMany({
      where: { status: 'received', attempts: { lt: MAX_WEBHOOK_ATTEMPTS }, receivedAt: { lt: new Date(Date.now() - olderThanMs) } },
      select: { id: true },
      orderBy: { receivedAt: 'asc' },
      take: 100
    })
  }
}
