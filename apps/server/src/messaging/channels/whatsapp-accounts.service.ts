import { Inject, Injectable } from '@nestjs/common'
import { Prisma } from '@nexora/db'
import type { BaileysAccount, PairingState } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../../audit/audit.service'
import type { AuthContext } from '../../auth/sessions.service'
import { conflict, notFound } from '../../core/errors'
import { PrismaService } from '../../core/providers'
import { EventsService } from '../../events/events.service'
import { WorkerRequestsService } from '../../queue/worker-requests.service'
import { MessagingService, NotSent, type MessageProvider } from '../messaging.service'
import { syncLinkedPhones } from './linked-phones'

const MAX_NUMBERS = 5
const WORKER_OFF = 'NEXORA’s background worker isn’t running, and linked phones need it. Start it and try again.'

/** Linked phones as the owner sees them. The api asks; the worker holds the connections. */
@Injectable()
export class WhatsAppAccountsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(WorkerRequestsService) private readonly worker: WorkerRequestsService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  /** In the api, "send with the linked phone" means asking the worker to. */
  registerRemote(): void {
    const provider: MessageProvider = {
      kind: 'wa_baileys',
      send: async ({ channel, to, text, byOwner }) => {
        const a = await this.worker.ask(channel.businessId, 'wa_send', { channelId: channel.id, to, text, byOwner: !!byOwner }, 25_000)
        if (a.state === 'not_started') throw new NotSent(WORKER_OFF, true)
        if (a.state === 'unknown') throw new Error('The worker didn’t confirm the message.')
        const f = a.result.failure as { reason: string; retryable: boolean; inDoubt: boolean } | undefined
        if (f && !f.inDoubt) throw new NotSent(f.reason, f.retryable)
        if (f || typeof a.result.providerMessageId !== 'string') throw new Error(f?.reason ?? 'no message id')
        return { providerMessageId: a.result.providerMessageId }
      }
    }
    this.messaging.register(provider)
  }

  async list(businessId: string): Promise<BaileysAccount[]> {
    const rows = await this.db.channel.findMany({ where: { businessId, kind: 'wa_baileys', status: { not: 'removed' } }, orderBy: { createdAt: 'asc' } })
    const since = new Date(Date.now() - 86_400_000)
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        label: r.label,
        phone: r.phone ? `+${r.phone}` : null,
        status: (['connected', 'pairing', 'logged_out', 'error'].includes(r.status) ? r.status : 'disconnected') as BaileysAccount['status'],
        lastActivityAt: r.lastActivityAt?.toISOString() ?? null,
        sentToday: await this.db.message.count({ where: { businessId, direction: 'out', status: { not: 'failed' }, createdAt: { gte: since }, conversation: { channelId: r.id } } }),
        dailyLimit: r.dailyLimit
      }))
    )
  }

  async add(ctx: AuthContext, label: string, req: Request): Promise<PairingState> {
    const open = await this.db.channel.findMany({ where: { businessId: ctx.businessId, kind: 'wa_baileys', status: { not: 'removed' } } })
    // A number that was never linked is reused instead of leaving an empty one behind.
    const unused = open.find((c) => !c.phone && c.status !== 'connected')
    if (!unused && open.length >= MAX_NUMBERS) throw conflict(`You can link up to ${MAX_NUMBERS} numbers.`)
    const channel = unused ? await this.db.channel.update({ where: { id: unused.id }, data: { label } }) : await this.db.channel.create({ data: { businessId: ctx.businessId, kind: 'wa_baileys', label, status: 'disconnected' } })
    await this.audit.record({ action: 'whatsapp.link_started', businessId: ctx.businessId, userId: ctx.userId, target: label, req })
    return this.begin(ctx.businessId, channel.id)
  }

  async reconnect(ctx: AuthContext, id: string, req: Request): Promise<PairingState> {
    await this.find(ctx.businessId, id)
    await this.audit.record({ action: 'whatsapp.reconnect', businessId: ctx.businessId, userId: ctx.userId, target: id, req })
    return this.begin(ctx.businessId, id)
  }

  private async begin(businessId: string, channelId: string): Promise<PairingState> {
    const hasSession = !!(await this.db.baileysAuthKey.findFirst({ where: { channelId }, select: { channelId: true } }))
    await this.db.channel.update({ where: { id: channelId }, data: { status: hasSession ? 'error' : 'pairing', lastError: hasSession ? 'Reconnecting…' : null, pairing: Prisma.DbNull } })
    const a = await this.worker.ask(businessId, 'wa_connect', { channelId }, 8_000)
    if (a.state === 'not_started') {
      await this.db.channel.update({ where: { id: channelId }, data: { status: 'disconnected', lastError: WORKER_OFF } })
      await this.changed(businessId)
      return { accountId: channelId, status: 'error', qr: null, message: WORKER_OFF }
    }
    await this.changed(businessId)
    return this.pairing(businessId, channelId)
  }

  async pairing(businessId: string, id: string): Promise<PairingState> {
    const c = await this.find(businessId, id)
    const p = c.pairing as { qr?: string; until?: string } | null
    if (c.status === 'connected') return { accountId: id, status: 'connected', qr: null, message: c.phone ? `Connected: +${c.phone}` : null }
    if (c.status === 'pairing') return p?.qr && Date.parse(p.until ?? '') > Date.now() ? { accountId: id, status: 'qr', qr: p.qr, message: null } : { accountId: id, status: 'waiting', qr: null, message: null }
    if (c.status === 'disconnected') return { accountId: id, status: 'expired', qr: null, message: c.lastError }
    return { accountId: id, status: c.lastError === 'Reconnecting…' ? 'waiting' : 'error', qr: null, message: c.lastError }
  }

  async remove(ctx: AuthContext, id: string, req: Request): Promise<{ unlinked: boolean }> {
    const c = await this.find(ctx.businessId, id)
    const unlinked = await this.unlink(ctx.businessId, id)
    await this.audit.record({ action: 'whatsapp.unlinked', businessId: ctx.businessId, userId: ctx.userId, target: c.label, meta: { confirmedByWhatsApp: unlinked }, req })
    return { unlinked }
  }

  /** The conversations stay: they are the business's records. The session is always deleted. */
  private async unlink(businessId: string, channelId: string): Promise<boolean> {
    const a = await this.worker.ask(businessId, 'wa_remove', { channelId }, 15_000)
    await this.db.baileysAuthKey.deleteMany({ where: { channelId } })
    await this.db.channel.update({ where: { id: channelId }, data: { status: 'removed', phone: null, pairing: Prisma.DbNull, lastError: null } })
    await this.changed(businessId)
    return a.state === 'done'
  }

  /** "Disconnect" on the integration: every linked number goes. */
  async removeAll(businessId: string): Promise<void> {
    for (const c of await this.db.channel.findMany({ where: { businessId, kind: 'wa_baileys', status: { not: 'removed' } }, select: { id: true } })) await this.unlink(businessId, c.id)
  }

  private async find(businessId: string, id: string) {
    const c = await this.db.channel.findFirst({ where: { id, businessId, kind: 'wa_baileys', status: { not: 'removed' } } })
    if (!c) throw notFound('number')
    return c
  }

  private async changed(businessId: string): Promise<void> {
    await syncLinkedPhones(this.db, businessId)
    await this.events.publish(businessId, 'whatsapp.changed', ['whatsapp.accounts', 'whatsapp.pairing', 'integrations.list', 'automations.list'])
  }
}
