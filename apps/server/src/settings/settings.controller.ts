import { Controller, Inject, Req } from '@nestjs/common'
import { integrationDef } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { invalid } from '../core/errors'
import { PrismaService } from '../core/providers'
import { IntegrationsService } from '../integrations/integrations.service'
import { NotificationsService } from '../notifications/notifications.service'
import { SettingsService } from './settings.service'

/** Owner notifications and ad spending limits. */
@Controller()
export class SettingsController {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(IntegrationsService) private readonly integrations: IntegrationsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService
  ) {}

  /* ---------------------------------------------------------- notifications ---- */

  @Endpoint('notifications.settings')
  notificationSettings(@Ctx() ctx: AuthContext): Promise<Out<'notifications.settings'>> {
    return this.settings.get(ctx.businessId, 'notifications.owner')
  }

  @Requires('notifications:manage')
  @Endpoint('notifications.updateSettings')
  async updateNotificationSettings(@Ctx() ctx: AuthContext, @Input() input: In<'notifications.updateSettings'>, @Req() req: Request): Promise<Out<'notifications.updateSettings'>> {
    if (input.whatsappEnabled && !input.recipientPhone) throw invalid('Add the phone number that should receive WhatsApp alerts.', { recipientPhone: 'Required' })
    if (input.whatsappEnabled && input.provider !== 'default' && !(await this.integrations.connectedSet(ctx.businessId)).has(input.provider)) {
      throw invalid(`${integrationDef(input.provider).name} isn’t connected.`)
    }
    const saved = await this.settings.set(ctx.businessId, 'notifications.owner', input)
    await this.audit.record({ action: 'notifications.updated', businessId: ctx.businessId, userId: ctx.userId, req })
    return saved
  }

  /** Shows a test notification and, if WhatsApp alerts are on, tries to send one. Reports what really happened. */
  @Requires('notifications:manage')
  @Endpoint('notifications.sendTest')
  sendTest(@Ctx() ctx: AuthContext): Promise<Out<'notifications.sendTest'>> {
    return this.notifications.sendTest(ctx.businessId)
  }

  @Endpoint('notifications.feed')
  async feed(@Ctx() ctx: AuthContext): Promise<Out<'notifications.feed'>> {
    const rows = await this.db.notification.findMany({ where: { businessId: ctx.businessId }, orderBy: { createdAt: 'desc' }, take: 50 })
    return rows.map((n) => ({ id: n.id, at: n.createdAt.toISOString(), event: n.event as Out<'notifications.feed'>[number]['event'], title: n.title, body: n.body, read: !!n.readAt, href: n.href }))
  }

  @Requires('business:read')
  @Endpoint('notifications.markAllRead')
  async markAllRead(@Ctx() ctx: AuthContext): Promise<Out<'notifications.markAllRead'>> {
    await this.db.notification.updateMany({ where: { businessId: ctx.businessId, readAt: null }, data: { readAt: new Date() } })
    return { ok: true }
  }

  /* ---------------------------------------------------------- spend limits ---- */

  @Endpoint('ads.guard')
  guard(@Ctx() ctx: AuthContext): Promise<Out<'ads.guard'>> {
    return this.settings.get(ctx.businessId, 'ads.spendGuard')
  }

  @Requires('ads:manage')
  @Endpoint('ads.updateGuard')
  async updateGuard(@Ctx() ctx: AuthContext, @Input() input: In<'ads.updateGuard'>, @Req() req: Request): Promise<Out<'ads.updateGuard'>> {
    if (input.dailyCap > input.monthlyCap) throw invalid('The daily limit can’t be higher than the monthly limit.', { dailyCap: 'Higher than the monthly limit' })
    const before = await this.settings.get(ctx.businessId, 'ads.spendGuard')
    const saved = await this.settings.set(ctx.businessId, 'ads.spendGuard', input)
    await this.audit.record({ action: 'ads.spend_limits_updated', businessId: ctx.businessId, userId: ctx.userId, meta: { before, after: saved }, req })
    return saved
  }
}
