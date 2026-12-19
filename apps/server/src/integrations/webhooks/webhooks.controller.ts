import { createHash } from 'node:crypto'
import { Controller, Get, Inject, Post, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import type { Logger } from 'pino'
import { Public } from '../../auth/permissions'
import { LOGGER } from '../../core/providers'
import { JOB_QUEUE, type JobQueue } from '../../queue/job-queue'
import { WebhookJob } from '../../queue/jobs'
import { MetaMessagingService } from '../../messaging/channels/meta-messaging.service'
import { IntegrationLogService } from '../integration-log.service'
import { ShopifyService } from '../shopify/shopify.service'
import { WebhookEventsService } from './webhook-events.service'
import { parseJsonKeepingIds } from './json'
import { verifyMetaSignature, verifyShopifyHmac } from './signatures'

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/

/**
 * Webhook receivers. They verify the signature on the raw bytes, store the event (deduplicated),
 * queue it and answer 200 at once — Shopify waits at most 5 seconds and retries slow or failed
 * deliveries. The actual work happens in the worker (WebhookJob).
 *
 * Bodies arrive raw (express.raw in app.ts) so the signature is checked on exactly what was sent.
 */
@Controller('webhooks')
export class WebhooksController {
  constructor(
    @Inject(ShopifyService) private readonly shopifyService: ShopifyService,
    @Inject(MetaMessagingService) private readonly meta: MetaMessagingService,
    @Inject(WebhookEventsService) private readonly events: WebhookEventsService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  @Public()
  @Post('shopify')
  async shopify(@Req() req: Request, @Res() res: Response): Promise<void> {
    const started = Date.now()
    const raw = req.body as unknown
    const topic = req.header('x-shopify-topic') ?? ''
    const shop = (req.header('x-shopify-shop-domain') ?? '').toLowerCase()
    const webhookId = req.header('x-shopify-webhook-id') ?? ''
    const eventId = req.header('x-shopify-event-id') ?? ''
    if (!Buffer.isBuffer(raw) || !topic || !SHOP_DOMAIN.test(shop) || !webhookId) {
      res.status(400).json({ ok: false })
      return
    }

    const target = await this.shopifyService.webhookTarget(shop)
    if (!target?.secret || !verifyShopifyHmac(raw, req.header('x-shopify-hmac-sha256'), target.secret)) {
      this.log.warn({ shop, topic, known: !!target }, 'rejected Shopify webhook: unknown store or bad signature')
      if (target) void this.logs.record(target.businessId, 'shopify', { action: 'webhook.rejected', ok: false, httpStatus: 401, durationMs: Date.now() - started, message: `Rejected ${topic}: signature didn’t match` })
      res.status(401).json({ ok: false })
      return
    }

    let body: Record<string, unknown>
    try {
      body = parseJsonKeepingIds(raw.toString('utf8')) as Record<string, unknown>
    } catch {
      res.status(400).json({ ok: false })
      return
    }

    // The same event can reach more than one subscription; the event id ties those together.
    const dedupeKey = `${topic}:${eventId || webhookId}`
    const stored = await this.events.accept({
      provider: 'shopify',
      businessId: target.businessId,
      topic,
      dedupeKey,
      payload: { body: body as object, shop, webhookId, eventId: eventId || null, triggeredAt: req.header('x-shopify-triggered-at') ?? null, apiVersion: req.header('x-shopify-api-version') ?? null }
    })
    if (!stored.duplicate) {
      try {
        await this.queue.enqueue(WebhookJob, [stored.id], { queue: 'shopify', unique: true, maxAttempts: 5 })
      } catch (err) {
        // Stored safely: the scheduler re-queues it when the queue is back.
        this.log.warn({ err, eventId: stored.id }, 'could not queue webhook event; it will be picked up later')
      }
    }
    void this.logs.record(target.businessId, 'shopify', {
      action: 'webhook.received',
      ok: true,
      httpStatus: 200,
      durationMs: Date.now() - started,
      message: `${stored.duplicate ? 'Repeat of' : 'Received'} ${topic}`
    })
    res.status(200).json({ ok: true })
  }

  /** Meta checks the address once when the owner enters it: the token must be one NEXORA made. */
  @Public()
  @Get('meta')
  async verifyMeta(@Req() req: Request, @Res() res: Response): Promise<void> {
    const q = req.query as Record<string, unknown>
    const token = typeof q['hub.verify_token'] === 'string' ? q['hub.verify_token'] : ''
    const challenge = typeof q['hub.challenge'] === 'string' ? q['hub.challenge'] : ''
    if (q['hub.mode'] !== 'subscribe' || !/^[\w-]{1,200}$/.test(challenge) || !(await this.meta.ownsVerifyToken(token))) {
      res.status(403).json({ ok: false })
      return
    }
    res.status(200).type('text/plain').send(challenge)
  }

  /**
   * Messages from WhatsApp (Cloud API), Messenger and Instagram. The signature is checked with the
   * app secret of the connection the delivery names, so one business can't send events for another.
   */
  @Public()
  @Post('meta')
  async metaEvents(@Req() req: Request, @Res() res: Response): Promise<void> {
    const started = Date.now()
    const raw = req.body as unknown
    if (!Buffer.isBuffer(raw)) {
      res.status(400).json({ ok: false })
      return
    }
    let body: Record<string, unknown>
    try {
      body = parseJsonKeepingIds(raw.toString('utf8')) as Record<string, unknown>
    } catch {
      res.status(400).json({ ok: false })
      return
    }
    const targets = body && typeof body === 'object' ? await this.meta.targets(body) : []
    const good = targets.filter((t) => verifyMetaSignature(raw, req.header('x-hub-signature-256'), t.secret))
    for (const t of targets.filter((x) => !good.includes(x))) {
      this.log.warn({ kind: t.kind }, 'rejected Meta webhook: bad signature')
      void this.logs.record(t.businessId, t.kind, { action: 'webhook.rejected', ok: false, httpStatus: 401, durationMs: Date.now() - started, message: 'Rejected a message event: its signature didn’t match. Check the app secret.' })
    }
    if (targets.length && !good.length) {
      res.status(401).json({ ok: false })
      return
    }
    for (const t of good) {
      const dedupeKey = `${t.businessId}:${createHash('sha256').update(JSON.stringify(t.entry)).digest('hex')}`
      const stored = await this.events.accept({ provider: 'meta', businessId: t.businessId, topic: t.kind, dedupeKey, payload: { entry: t.entry as object } })
      if (stored.duplicate) continue
      try {
        await this.queue.enqueue(WebhookJob, [stored.id], { queue: 'messages', unique: true, maxAttempts: 5 })
      } catch (err) {
        this.log.warn({ err, eventId: stored.id }, 'could not queue webhook event; it will be picked up later')
      }
    }
    // Events for accounts NEXORA doesn't know are acknowledged, or Meta would keep repeating them.
    res.status(200).json({ ok: true })
  }
}
