import { Controller, Inject, Req } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { Request } from 'express'
import { SupportService } from '../ai/support.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import { RateLimitService } from '../auth/rate-limit.service'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { tooMany } from '../core/errors'
import { WhatsAppAccountsService } from './channels/whatsapp-accounts.service'
import { InboxService } from './inbox.service'

/** The inbox for every channel, and linked WhatsApp phones (Phase 5). */
@Controller()
export class MessagingController {
  constructor(
    @Inject(InboxService) private readonly inbox: InboxService,
    @Inject(SupportService) private readonly support: SupportService,
    @Inject(WhatsAppAccountsService) private readonly phones: WhatsAppAccountsService,
    @Inject(RateLimitService) private readonly limits: RateLimitService
  ) {}

  @Endpoint('inbox.list')
  list(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.list'>): Promise<Out<'inbox.list'>> {
    return this.inbox.list(ctx.businessId, input)
  }

  @Endpoint('inbox.counts')
  counts(@Ctx() ctx: AuthContext): Promise<Out<'inbox.counts'>> {
    return this.inbox.counts(ctx.businessId)
  }

  @Endpoint('inbox.messages')
  messages(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.messages'>): Promise<Out<'inbox.messages'>> {
    return this.inbox.messages(ctx.businessId, input.id)
  }

  @Requires('support:manage')
  @Endpoint('inbox.send')
  send(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.send'>): Promise<Out<'inbox.send'>> {
    return this.inbox.send(ctx.businessId, input.id, input.text, input.requestId ?? randomUUID())
  }

  @Requires('support:manage')
  @Endpoint('inbox.markRead')
  async markRead(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.markRead'>): Promise<Out<'inbox.markRead'>> {
    await this.inbox.markRead(ctx.businessId, input.id)
    return { ok: true }
  }

  @Requires('support:manage')
  @Endpoint('inbox.setMode')
  setMode(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.setMode'>): Promise<Out<'inbox.setMode'>> {
    return this.inbox.setMode(ctx.businessId, input.id, input.mode)
  }

  @Requires('support:manage')
  @Endpoint('inbox.setStatus')
  setStatus(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.setStatus'>): Promise<Out<'inbox.setStatus'>> {
    return this.inbox.setStatus(ctx.businessId, input.id, input.status)
  }

  @Requires('support:manage')
  @Endpoint('inbox.suggest')
  async suggest(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.suggest'>): Promise<Out<'inbox.suggest'>> {
    await this.limits.ai(ctx.businessId)
    return this.support.suggest(ctx.businessId, input.id)
  }

  @Requires('support:manage')
  @Endpoint('inbox.discardDraft')
  discardDraft(@Ctx() ctx: AuthContext, @Input() input: In<'inbox.discardDraft'>): Promise<Out<'inbox.discardDraft'>> {
    return this.inbox.discardDraft(ctx.businessId, input.id)
  }

  /* ---------------------------------------------------------- linked phones ---- */

  @Endpoint('whatsapp.accounts')
  accounts(@Ctx() ctx: AuthContext): Promise<Out<'whatsapp.accounts'>> {
    return this.phones.list(ctx.businessId)
  }

  @Requires('integrations:manage')
  @Endpoint('whatsapp.addAccount')
  addAccount(@Ctx() ctx: AuthContext, @Input() input: In<'whatsapp.addAccount'>, @Req() req: Request): Promise<Out<'whatsapp.addAccount'>> {
    return this.phones.add(ctx, input.label, req)
  }

  // The code links a device to the owner's WhatsApp, so seeing it needs the same permission as connecting.
  @Requires('integrations:manage')
  @Endpoint('whatsapp.pairing')
  pairing(@Ctx() ctx: AuthContext, @Input() input: In<'whatsapp.pairing'>): Promise<Out<'whatsapp.pairing'>> {
    return this.phones.pairing(ctx.businessId, input.id)
  }

  @Requires('integrations:manage')
  @Endpoint('whatsapp.reconnect')
  reconnect(@Ctx() ctx: AuthContext, @Input() input: In<'whatsapp.reconnect'>, @Req() req: Request): Promise<Out<'whatsapp.reconnect'>> {
    return this.phones.reconnect(ctx, input.id, req)
  }

  @Requires('integrations:manage')
  @Endpoint('whatsapp.removeAccount')
  async removeAccount(@Ctx() ctx: AuthContext, @Input() input: In<'whatsapp.removeAccount'>, @Req() req: Request): Promise<Out<'whatsapp.removeAccount'>> {
    await this.phones.remove(ctx, input.id, req)
    return { ok: true }
  }
}
