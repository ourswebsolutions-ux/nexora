import { timingSafeEqual } from 'node:crypto'
import { Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common'
import { databaseErrorReason } from '@nexora/db'
import { INTEGRATIONS } from '@nexora/shared'
import type { Request, Response } from 'express'
import type { Logger } from 'pino'
import { Public, Requires } from '../auth/permissions'
import type { Config } from '../config/env'
import { Endpoint, type Out } from '../core/contract'
import { forbidden } from '../core/errors'
import { CONFIG, LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue'
import { VERSION } from '../version'
import { buildOpenApi } from './openapi'

const WORKER_ONLINE_MS = 3 * 60_000
const HEALTH_TIMEOUT_MS = 3_000
const OUTSIDE_TIMEOUT_MS = 5_000
const OUTSIDE_CACHE_MS = 60_000
const STARTED_AT = new Date().toISOString()
const nameOf = (kind: string): string => INTEGRATIONS.find((d) => d.kind === kind)?.name ?? kind

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref())])
}

@Controller()
export class SystemController {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  /** Swapped in tests; the checks below only ever call this server's own public address. */
  fetchImpl: typeof fetch = fetch
  private outside: { at: number; web: Out<'system.status'>['web']; webhooks: Out<'system.status'>['webhooks'] } | null = null

  /**
   * Owner-facing health: database, worker heartbeat, queue counts, the web app, webhooks and
   * connections. The checks of the public address are cached for a minute.
   */
  @Requires('system:read')
  @Endpoint('system.status')
  async status(): Promise<Out<'system.status'>> {
    let database: 'ok' | 'error' = 'ok'
    let databaseMs: number | null = null
    let lastSeenAt: string | null = null
    let integrations: Out<'system.status'>['integrations'] = { connected: 0, problems: [] }
    let backup: Out<'system.status'>['backup'] = null
    try {
      const t0 = performance.now()
      await within(this.db.$queryRaw`SELECT 1`, HEALTH_TIMEOUT_MS)
      databaseMs = Math.round(performance.now() - t0)
      const [hb, rows, bk] = await Promise.all([
        this.db.systemSetting.findUnique({ where: { key: 'worker.heartbeat' } }),
        this.db.integration.findMany({ where: { enabled: true }, select: { kind: true, status: true, lastError: true } }),
        this.db.systemSetting.findUnique({ where: { key: 'backup.last' } })
      ])
      lastSeenAt = (hb?.value as { at?: string } | undefined)?.at ?? null
      const b = bk?.value as { at?: string; ok?: boolean; detail?: string; bytes?: number } | undefined
      backup = b?.at ? { at: b.at, ok: b.ok === true, detail: String(b.detail ?? ''), bytes: Number(b.bytes ?? 0) } : null
      integrations = {
        connected: rows.filter((r) => r.status === 'connected').length,
        problems: rows.filter((r) => r.status === 'error').map((r) => ({ kind: r.kind, name: nameOf(r.kind), error: r.lastError ?? 'It reported a problem.' }))
      }
    } catch (err) {
      database = 'error'
      this.log.error({ reason: databaseErrorReason(err) }, 'database check failed')
    }
    let queues: Out<'system.status'>['queues'] = []
    try {
      queues = await within(this.queue.stats(), HEALTH_TIMEOUT_MS)
    } catch (err) {
      this.log.warn({ err }, 'queue stats unavailable')
    }
    const online = !!lastSeenAt && Date.now() - new Date(lastSeenAt).getTime() < WORKER_ONLINE_MS
    const outside = await this.checkOutside()
    return { version: VERSION, mode: this.config.mode, startedAt: STARTED_AT, checkedAt: new Date().toISOString(), database, databaseMs, worker: { online, lastSeenAt }, queues, web: outside.web, webhooks: outside.webhooks, integrations, backup }
  }

  private async checkOutside(): Promise<{ web: Out<'system.status'>['web']; webhooks: Out<'system.status'>['webhooks'] }> {
    if (this.outside && Date.now() - this.outside.at < OUTSIDE_CACHE_MS) return this.outside
    const c = this.config
    const reach = async (url: string, html: boolean): Promise<boolean> => {
      try {
        const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(OUTSIDE_TIMEOUT_MS), redirect: 'manual', headers: { accept: html ? 'text/html' : 'application/json' } })
        return res.ok && (!html || (res.headers.get('content-type') ?? '').includes('text/html'))
      } catch {
        return false
      }
    }
    let web: Out<'system.status'>['web']
    if (c.WEB_DIR) web = { state: 'ok', detail: 'Served by this server.' }
    else if (c.mode === 'local') web = { state: 'unknown', detail: 'Served separately (development).' }
    else web = (await reach(`${new URL(c.PUBLIC_URL).origin}/`, true)) ? { state: 'ok', detail: `Answers at ${new URL(c.PUBLIC_URL).host}.` } : { state: 'error', detail: `${new URL(c.PUBLIC_URL).host} didn’t answer from this server. Check the reverse proxy (Caddy) and the domain’s DNS.` }
    let webhooks: Out<'system.status'>['webhooks']
    if (!c.webhookBase)
      webhooks = { state: 'none', address: null, detail: c.mode === 'local' ? 'This computer has no public https address, so Shopify is checked every 5 minutes and Meta messages can’t arrive. A VPS doesn’t have this limit.' : 'No public https address is set (PUBLIC_URL or WEBHOOK_BASE_URL).' }
    else {
      const address = `${c.webhookBase}/api/v1/webhooks/`
      webhooks = (await reach(`${c.webhookBase}/api/v1/health`, false)) ? { state: 'ok', address, detail: 'Shopify and Meta can reach this server.' } : { state: 'error', address, detail: 'The public address didn’t answer. Shopify falls back to checking every 30 minutes; Meta messages may be missed.' }
    }
    this.outside = { at: Date.now(), web, webhooks }
    return this.outside
  }

  /**
   * For Docker, Caddy and the desktop app: 200 when the database answers, 503 otherwise. Says only
   * that this is a NEXORA server and whether it runs on a VPS or a computer, so the desktop app can
   * tell a wrong address from a stopped server.
   */
  @Public()
  @Get('health')
  async health(@Res() res: Response): Promise<void> {
    try {
      await within(this.db.$queryRaw`SELECT 1`, HEALTH_TIMEOUT_MS)
      res.status(200).json({ ok: true, app: 'nexora', mode: this.config.mode })
    } catch {
      res.status(503).json({ ok: false, app: 'nexora', mode: this.config.mode })
    }
  }

  @Public()
  @Get('openapi.json')
  openapi(@Res() res: Response): void {
    if (!this.config.apiDocs) {
      res.status(404).json({ error: { code: 'not_found', message: 'API documentation is turned off on this server.', fieldErrors: {}, requestId: '' } })
      return
    }
    res.json(buildOpenApi())
  }

  /**
   * Worker → api ping on the private network (Caddy does not route /api/v1/internal/*).
   * Requires the shared INTERNAL_TOKEN; it only triggers delivery of rows already in the outbox.
   */
  @Public()
  @Post('internal/events/wake')
  @HttpCode(204)
  wake(@Req() req: Request): void {
    const expected = this.config.INTERNAL_TOKEN
    const got = (req.header('authorization') ?? '').replace(/^Bearer /, '')
    if (!expected || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) throw forbidden()
    this.events.wake()
  }
}
