import { Inject, Injectable } from '@nestjs/common'
import type { IntegrationKind } from '@nexora/shared'
import type { Logger } from 'pino'
import { LOGGER, PrismaService } from '../core/providers'

export interface LogEntry {
  action: string
  ok: boolean
  httpStatus?: number | null
  durationMs: number
  /** Plain language, no secrets, no customer data. */
  message?: string
}

/**
 * Integration history: one row per provider call or received webhook. Written best-effort — a
 * failure to log never fails the operation itself. Rows older than 30 days are removed by the
 * cleanup job.
 */
@Injectable()
export class IntegrationLogService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async record(businessId: string, kind: IntegrationKind, e: LogEntry): Promise<void> {
    try {
      await this.db.integrationLog.create({
        data: { businessId, kind, action: e.action.slice(0, 64), ok: e.ok, httpStatus: e.httpStatus ?? null, durationMs: Math.max(0, Math.round(e.durationMs)), message: (e.message ?? '').slice(0, 500) }
      })
    } catch (err) {
      this.log.warn({ err, kind, action: e.action }, 'could not write integration log')
    }
  }

  recorder(businessId: string, kind: IntegrationKind): (e: LogEntry) => void {
    return (e) => void this.record(businessId, kind, e)
  }
}
