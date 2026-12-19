import type { IncomingMessage, Server } from 'node:http'
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common'
import { databaseErrorReason } from '@nexora/db'
import type { EndpointId } from '@nexora/shared'
import type { Logger } from 'pino'
import { debounceTime, type Subscription } from 'rxjs'
import { WebSocketServer, type WebSocket } from 'ws'
import { SessionsService } from '../auth/sessions.service'
import type { Config } from '../config/env'
import { CONFIG, LOGGER, PrismaService } from '../core/providers'
import { EventsService, type LiveEvent } from './events.service'

export const LIVE_PATH = '/api/v1/events'
const POLL_MS = 2_000
const PING_MS = 30_000

function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

/**
 * Pushes domain events to open dashboards over WebSocket. A socket is accepted only with a valid
 * session cookie and from an allowed origin (prevents cross-site WebSocket hijacking), and only
 * receives its own business's events. Delivery is driven by the outbox table: an in-process wake
 * signal or the worker's ping delivers at once, and a 2-second poll catches anything missed.
 */
@Injectable()
export class LiveHub implements OnModuleDestroy {
  private wss: WebSocketServer | null = null
  private readonly clients = new Map<WebSocket, { businessId: string; alive: boolean }>()
  /** Last delivered outbox id; null until the first successful read (start from "now"). */
  private cursor: bigint | null = null
  private timer: NodeJS.Timeout | null = null
  private pinger: NodeJS.Timeout | null = null
  private sub: Subscription | null = null
  private delivering = false
  private failing = false
  private idlePolls = 0

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  /** Never waits on the database: the api must start (and report 503 on /health) while it is down. */
  attach(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 })
    server.on('upgrade', (req, socket, head) => {
      if ((req.url ?? '').split('?')[0] !== LIVE_PATH) return
      void this.authorize(req).then((businessId) => {
        if (!businessId || !this.wss) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          socket.destroy()
          return
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => this.add(ws, businessId))
      })
    })
    this.timer = setInterval(() => void this.deliver(), POLL_MS)
    this.pinger = setInterval(() => this.ping(), PING_MS)
    this.sub = this.events.wake$.pipe(debounceTime(25)).subscribe(() => void this.deliver())
  }

  private async authorize(req: IncomingMessage): Promise<string | null> {
    const origin = req.headers.origin
    if (origin && !this.config.allowedOrigins.includes(origin)) return null
    const token = cookieValue(req.headers.cookie, this.sessions.cookieName)
    if (!token) return null
    try {
      return (await this.sessions.resolve(token))?.businessId ?? null
    } catch {
      return null
    }
  }

  private add(ws: WebSocket, businessId: string): void {
    this.clients.set(ws, { businessId, alive: true })
    ws.on('pong', () => {
      const c = this.clients.get(ws)
      if (c) c.alive = true
    })
    ws.on('close', () => this.clients.delete(ws))
    ws.on('error', () => this.clients.delete(ws))
    // Clients never need to send anything; ignore input.
    ws.on('message', () => undefined)
  }

  private ping(): void {
    for (const [ws, c] of this.clients) {
      if (!c.alive) {
        ws.terminate()
        this.clients.delete(ws)
        continue
      }
      c.alive = false
      ws.ping()
    }
  }

  async deliver(): Promise<void> {
    if (this.delivering) return
    this.delivering = true
    try {
      if (this.cursor === null) {
        const last = await this.db.domainEvent.findFirst({ orderBy: { id: 'desc' }, select: { id: true } })
        this.cursor = last?.id ?? 0n
        return
      }
      const rows = await this.db.domainEvent.findMany({ where: { id: { gt: this.cursor } }, orderBy: { id: 'asc' }, take: 500 })
      if (this.failing) this.log.info('live event delivery recovered')
      this.failing = false
      // If the outbox went backwards (database restored or recreated), follow it instead of
      // waiting for ids to pass the old cursor. Checked about every 30 seconds while idle.
      if (rows.length === 0 && ++this.idlePolls % 15 === 0) {
        const last = await this.db.domainEvent.findFirst({ orderBy: { id: 'desc' }, select: { id: true } })
        if ((last?.id ?? 0n) < this.cursor) this.cursor = last?.id ?? 0n
      }
      for (const r of rows) {
        this.cursor = r.id
        const payload = r.payload as { invalidate?: EndpointId[] }
        const msg: LiveEvent = { id: r.id.toString(), type: r.type, invalidate: payload.invalidate ?? [] }
        const text = JSON.stringify(msg)
        for (const [ws, c] of this.clients) if (c.businessId === r.businessId && ws.readyState === ws.OPEN) ws.send(text)
      }
    } catch (err) {
      // Logged once per outage, not on every 2-second poll.
      if (!this.failing) this.log.warn({ reason: databaseErrorReason(err) }, 'live event delivery paused; retrying every 2 seconds')
      this.failing = true
    } finally {
      this.delivering = false
    }
  }

  get connections(): number {
    return this.clients.size
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.pinger) clearInterval(this.pinger)
    this.sub?.unsubscribe()
    for (const ws of this.clients.keys()) ws.terminate()
    this.clients.clear()
    this.wss?.close()
  }
}
