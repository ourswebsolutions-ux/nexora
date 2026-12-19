import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { EndpointId } from '@nexora/shared'
import type { Logger } from 'pino'
import { Subject } from 'rxjs'
import type { Config } from '../config/env'
import { CONFIG, LOGGER, PrismaService } from '../core/providers'

/** What dashboards receive: which data changed, so they refetch exactly that. */
export interface LiveEvent {
  id: string
  type: string
  invalidate: EndpointId[]
}

/**
 * Domain-event outbox (§2.3.3). Events are rows in DomainEvent, written in the same transaction as
 * the change. The api pushes them to open dashboards over WebSocket; the worker, which has no
 * sockets, pings the api over the private network — and if that ping is lost, the api's 2-second
 * catch-up poll still delivers the event.
 */
@Injectable()
export class EventsService {
  /** In-process signal: "new rows may be waiting". */
  readonly wake$ = new Subject<void>()

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async publish(businessId: string, type: string, invalidate: EndpointId[], tx?: Prisma.TransactionClient): Promise<void> {
    await (tx ?? this.db).domainEvent.create({ data: { businessId, type, payload: { invalidate } } })
    if (!tx) this.wake()
  }

  /** Call after the transaction that published events has committed. */
  wake(): void {
    this.wake$.next()
  }

  /** Worker side: tell the api to deliver now instead of at its next poll. Best effort. */
  async pingApi(): Promise<void> {
    if (!this.config.INTERNAL_API_URL || !this.config.INTERNAL_TOKEN) return
    try {
      await fetch(`${this.config.INTERNAL_API_URL.replace(/\/$/, '')}/api/v1/internal/events/wake`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.config.INTERNAL_TOKEN}` },
        signal: AbortSignal.timeout(2000)
      })
    } catch (err) {
      this.log.debug({ err }, 'event ping to api failed; the api poll will deliver it')
    }
  }
}
