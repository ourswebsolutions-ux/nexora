import { Controller, Inject, Req } from '@nestjs/common'
import { integrationDef } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { invalid } from '../core/errors'
import { SettingsService } from '../settings/settings.service'
import { IntegrationsService } from './integrations.service'

@Controller()
export class IntegrationsController {
  constructor(
    @Inject(IntegrationsService) private readonly integrations: IntegrationsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  @Endpoint('integrations.list')
  list(@Ctx() ctx: AuthContext): Promise<Out<'integrations.list'>> {
    return this.integrations.list(ctx.businessId)
  }

  @Requires('integrations:manage')
  @Endpoint('integrations.connect')
  connect(@Ctx() ctx: AuthContext, @Input() input: In<'integrations.connect'>, @Req() req: Request): Promise<Out<'integrations.connect'>> {
    return this.integrations.connect(ctx, input, req)
  }

  @Requires('integrations:manage')
  @Endpoint('integrations.disconnect')
  disconnect(@Ctx() ctx: AuthContext, @Input() input: In<'integrations.disconnect'>, @Req() req: Request): Promise<Out<'integrations.disconnect'>> {
    return this.integrations.disconnect(ctx, input.kind, req)
  }

  @Requires('integrations:manage')
  @Endpoint('integrations.setEnabled')
  setEnabled(@Ctx() ctx: AuthContext, @Input() input: In<'integrations.setEnabled'>, @Req() req: Request): Promise<Out<'integrations.setEnabled'>> {
    return this.integrations.setEnabled(ctx, input.kind, input.enabled, req)
  }

  @Requires('integrations:manage')
  @Endpoint('integrations.test')
  test(@Ctx() ctx: AuthContext, @Input() input: In<'integrations.test'>, @Req() req: Request): Promise<Out<'integrations.test'>> {
    return this.integrations.test(ctx, input.kind, req)
  }

  @Endpoint('integrations.activity')
  activity(@Ctx() ctx: AuthContext, @Input() input: In<'integrations.activity'>): Promise<Out<'integrations.activity'>> {
    return this.integrations.activity(ctx.businessId, input.kind)
  }

  @Endpoint('integrations.choices')
  choices(@Ctx() ctx: AuthContext, @Input() input: In<'integrations.choices'>): Promise<Out<'integrations.choices'>> {
    return this.integrations.choices(ctx.businessId, input.kind)
  }

  @Endpoint('whatsapp.routing')
  routing(@Ctx() ctx: AuthContext): Promise<Out<'whatsapp.routing'>> {
    return this.settings.get(ctx.businessId, 'whatsapp.routing')
  }

  @Requires('integrations:manage')
  @Endpoint('whatsapp.updateRouting')
  async updateRouting(@Ctx() ctx: AuthContext, @Input() input: In<'whatsapp.updateRouting'>, @Req() req: Request): Promise<Out<'whatsapp.updateRouting'>> {
    const connected = await this.integrations.connectedSet(ctx.businessId)
    if (input.defaultProvider && !connected.has(input.defaultProvider)) throw invalid(`${integrationDef(input.defaultProvider).name} isn’t connected.`)
    if (input.fallbackEnabled && !(connected.has('wa_baileys') && connected.has('wa_cloud'))) throw invalid('Backup sending needs both WhatsApp connections, each with its own number.')
    const saved = await this.settings.set(ctx.businessId, 'whatsapp.routing', input)
    await this.audit.record({ action: 'whatsapp.routing_updated', businessId: ctx.businessId, userId: ctx.userId, meta: saved, req })
    return saved
  }
}
