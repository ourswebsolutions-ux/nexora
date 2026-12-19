import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { Request } from 'express'
import type { Logger } from 'pino'
import { LOGGER, PrismaService } from '../core/providers'

export interface AuditEntry {
  action: string
  businessId?: string | null
  userId?: string | null
  target?: string | null
  /** Non-secret details only: names of credentials, never values or hints. */
  meta?: Prisma.InputJsonValue
  req?: Pick<Request, 'ip' | 'headers'>
}

/**
 * Security audit trail: sign-ins, password and session changes, credential changes, integration
 * and automation switches. Writing never blocks the action: a failure is logged instead.
 */
@Injectable()
export class AuditService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async record(e: AuditEntry, tx?: Prisma.TransactionClient): Promise<void> {
    const data = {
      action: e.action,
      businessId: e.businessId ?? null,
      userId: e.userId ?? null,
      target: e.target ?? null,
      meta: e.meta,
      ip: (e.req?.ip ?? '').slice(0, 45),
      userAgent: String(e.req?.headers['user-agent'] ?? '').slice(0, 255)
    }
    try {
      await (tx ?? this.db).auditLog.create({ data })
    } catch (err) {
      if (tx) throw err
      this.log.error({ err, action: e.action }, 'audit log write failed')
    }
  }
}
