import { Controller, Inject, Req } from '@nestjs/common'
import { Preferences } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { notFound } from '../core/errors'
import { PrismaService } from '../core/providers'

const DEFAULT_PREFERENCES: Preferences = { theme: 'system', accent: 'indigo', sidebar: 'expanded', density: 'comfortable', dashboardRange: '30d' }

/** Business details (scoped to the signed-in user's business) and the user's own preferences. */
@Controller()
export class BusinessController {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  @Endpoint('business.get')
  async get(@Ctx() ctx: AuthContext): Promise<Out<'business.get'>> {
    const b = await this.db.business.findUnique({ where: { id: ctx.businessId } })
    if (!b) throw notFound('business')
    return b
  }

  @Requires('business:manage')
  @Endpoint('business.update')
  async update(@Ctx() ctx: AuthContext, @Input() input: In<'business.update'>, @Req() req: Request): Promise<Out<'business.update'>> {
    const before = await this.db.business.findUnique({ where: { id: ctx.businessId } })
    if (!before) throw notFound('business')
    const data = { ...input, currency: input.currency.toUpperCase(), country: input.country.toUpperCase() }
    const after = await this.db.business.update({ where: { id: ctx.businessId }, data })
    const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => before[k] !== after[k])
    if (changed.length) await this.audit.record({ action: 'business.updated', businessId: ctx.businessId, userId: ctx.userId, meta: { changed }, req })
    return after
  }

  @Endpoint('preferences.get')
  async preferences(@Ctx() ctx: AuthContext): Promise<Out<'preferences.get'>> {
    const u = await this.db.user.findUnique({ where: { id: ctx.userId }, select: { preferences: true } })
    const parsed = Preferences.safeParse(u?.preferences)
    return parsed.success ? parsed.data : DEFAULT_PREFERENCES
  }

  /** Appearance is personal: any signed-in user may change their own. */
  @Requires('business:read')
  @Endpoint('preferences.update')
  async updatePreferences(@Ctx() ctx: AuthContext, @Input() input: In<'preferences.update'>): Promise<Out<'preferences.update'>> {
    await this.db.user.update({ where: { id: ctx.userId }, data: { preferences: input } })
    return input
  }
}
