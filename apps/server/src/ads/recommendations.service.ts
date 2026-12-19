import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { Recommendation } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import { AppError, conflict, notFound } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { ADS_DEPENDENTS } from '../integrations/meta/meta-ads.service'
import { AdsService, type Actor } from './ads.service'

export const RECOMMENDATION = 'ads.recommendation'
const SCREENS = [...ADS_DEPENDENTS, 'ads.recommendations' as const]

interface Payload {
  kind: 'pause' | 'increase_budget' | 'decrease_budget'
  campaignId: string
  campaignName: string
  title: string
  reason: string
  change: { from: number | null; to: number | null } | null
  blockedReason: string | null
  /** The automation or workflow that suggested it. */
  source: string
}

/**
 * Suggested ad changes (Approval rows). Nothing changes until the owner approves; approving runs
 * the same checked path as making the change by hand, so spending limits still apply.
 */
@Injectable()
export class RecommendationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AdsService) private readonly ads: AdsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  /** Adds a suggestion unless the same one is already waiting. */
  async suggest(
    businessId: string,
    s: { kind: Payload['kind']; campaignId: string; to?: number; reason: string; source: string }
  ): Promise<{ id: string; created: boolean; title: string }> {
    const c = await this.db.campaign.findFirst({ where: { id: s.campaignId, businessId } })
    if (!c) throw notFound('campaign')
    const waiting = await this.db.approval.findMany({ where: { businessId, kind: RECOMMENDATION, status: 'pending' }, select: { id: true, payload: true } })
    const same = waiting.find((w) => (w.payload as unknown as Payload).campaignId === c.id && (w.payload as unknown as Payload).kind === s.kind)
    const from = c.dailyBudget === null ? null : Number(c.dailyBudget)
    const title =
      s.kind === 'pause' ? `Pause “${c.name}”` : s.kind === 'increase_budget' ? `Raise the daily budget of “${c.name}” to ${s.to?.toFixed(2)}` : `Lower the daily budget of “${c.name}” to ${s.to?.toFixed(2)}`
    if (same) return { id: same.id, created: false, title }
    const payload: Payload = { kind: s.kind, campaignId: c.id, campaignName: c.name, title, reason: s.reason, change: s.kind === 'pause' ? null : { from, to: s.to ?? null }, blockedReason: null, source: s.source }
    const row = await this.db.approval.create({ data: { businessId, kind: RECOMMENDATION, payload: payload as unknown as Prisma.InputJsonValue } })
    await this.events.publish(businessId, 'ads.changed', SCREENS)
    return { id: row.id, created: true, title }
  }

  async list(businessId: string): Promise<Recommendation[]> {
    const rows = await this.db.approval.findMany({
      where: { businessId, kind: RECOMMENDATION, OR: [{ status: 'pending' }, { createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }] },
      orderBy: { createdAt: 'desc' },
      take: 100
    })
    return rows.map(toApi).sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending'))
  }

  async decide(actor: Actor, id: string, decision: 'approve' | 'reject', req?: Request): Promise<Recommendation> {
    const row = await this.db.approval.findFirst({ where: { id, businessId: actor.businessId, kind: RECOMMENDATION } })
    if (!row) throw notFound('suggestion')
    // A suggestion the spending limits stopped can be dismissed, or approved again after changing them.
    if (row.status !== 'pending' && row.status !== 'blocked') throw conflict('This suggestion was already decided.')
    const p = row.payload as unknown as Payload
    // Claim it first, so a double click can't apply the change twice.
    const claimed = await this.db.approval.updateMany({ where: { id, status: row.status }, data: { status: decision === 'approve' ? 'approved' : 'rejected', decidedById: actor.userId, decidedAt: new Date() } })
    if (claimed.count !== 1) throw conflict('This suggestion was already decided.')
    if (decision === 'approve') {
      try {
        if (p.kind === 'pause') await this.ads.setStatus(actor, p.campaignId, 'paused', req)
        else if (p.change?.to) {
          // What the owner approves is "from X to Y": if X is no longer true, it is not applied.
          const now = await this.db.campaign.findFirst({ where: { id: p.campaignId, businessId: actor.businessId }, select: { dailyBudget: true } })
          if (!now) throw notFound('campaign')
          if (p.change.from !== null && Number(now.dailyBudget) !== p.change.from) throw conflict('The budget was changed after this was suggested, so it wasn’t applied. Dismiss this suggestion.')
          await this.ads.update(actor, { id: p.campaignId, dailyBudget: p.change.to }, req)
        }
        await this.db.approval.update({ where: { id }, data: { status: 'executed', reason: null } })
      } catch (e) {
        if (e instanceof AppError && (e.status === 409 || e.status === 404)) {
          // The spending limits (or the campaign's state) stop it: recorded, nothing changed.
          await this.db.approval.update({ where: { id }, data: { status: 'blocked', reason: e.message.slice(0, 500), payload: { ...p, blockedReason: e.message } as unknown as Prisma.InputJsonValue } })
        } else {
          // Meta didn't answer: the owner can try again.
          await this.db.approval.update({ where: { id }, data: { status: row.status, decidedById: null, decidedAt: null } })
          throw e
        }
      }
    }
    const after = await this.db.approval.findUniqueOrThrow({ where: { id } })
    await this.audit.record({ action: decision === 'approve' ? (after.status === 'blocked' ? 'ads.suggestion_blocked' : 'ads.suggestion_approved') : 'ads.suggestion_rejected', businessId: actor.businessId, userId: actor.userId, target: p.campaignId, meta: { kind: p.kind, title: p.title }, req })
    await this.events.publish(actor.businessId, 'ads.changed', SCREENS)
    return toApi(after)
  }
}

function toApi(row: { id: string; status: string; payload: unknown; createdAt: Date; reason: string | null }): Recommendation {
  const p = row.payload as Payload
  const status = row.status === 'expired' ? 'rejected' : (row.status as Recommendation['status'])
  return {
    id: row.id,
    kind: p.kind,
    campaignId: p.campaignId,
    campaignName: p.campaignName,
    title: p.title,
    reason: p.reason,
    change: p.change,
    status,
    blockedReason: status === 'blocked' ? (p.blockedReason ?? row.reason) : null,
    createdAt: row.createdAt.toISOString()
  }
}
