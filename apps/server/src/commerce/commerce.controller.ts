import { Controller, Inject, Req } from '@nestjs/common'
import type { Request } from 'express'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { OrderRepliesService } from '../automations/order-replies.service'
import { OrdersService } from './orders.service'

/** Orders and products synced from Shopify (Phase 3). */
@Controller()
export class CommerceController {
  constructor(
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(OrderRepliesService) private readonly replies: OrderRepliesService
  ) {}

  @Endpoint('orders.list')
  list(@Ctx() ctx: AuthContext, @Input() input: In<'orders.list'>): Promise<Out<'orders.list'>> {
    return this.orders.list(ctx.businessId, input)
  }

  @Endpoint('orders.counts')
  counts(@Ctx() ctx: AuthContext): Promise<Out<'orders.counts'>> {
    return this.orders.counts(ctx.businessId)
  }

  @Endpoint('orders.get')
  get(@Ctx() ctx: AuthContext, @Input() input: In<'orders.get'>): Promise<Out<'orders.get'>> {
    return this.orders.get(ctx.businessId, input.id)
  }

  @Requires('orders:manage')
  @Endpoint('orders.confirm')
  confirm(@Ctx() ctx: AuthContext, @Input() input: In<'orders.confirm'>, @Req() req: Request): Promise<Out<'orders.confirm'>> {
    return this.orders.confirm(ctx, input.id, req)
  }

  @Requires('orders:manage')
  @Endpoint('orders.cancel')
  cancel(@Ctx() ctx: AuthContext, @Input() input: In<'orders.cancel'>, @Req() req: Request): Promise<Out<'orders.cancel'>> {
    return this.orders.cancel(ctx, input.id, input.reason, req)
  }

  @Requires('orders:manage')
  @Endpoint('orders.updateAddress')
  updateAddress(@Ctx() ctx: AuthContext, @Input() input: In<'orders.updateAddress'>, @Req() req: Request): Promise<Out<'orders.updateAddress'>> {
    return this.orders.updateAddress(ctx, input.id, input.address, req)
  }

  @Requires('orders:manage')
  @Endpoint('orders.resendConfirmation')
  resend(@Ctx() ctx: AuthContext, @Input() input: In<'orders.resendConfirmation'>, @Req() req: Request): Promise<Out<'orders.resendConfirmation'>> {
    return this.replies.resend(ctx, input.id, req)
  }

  @Endpoint('ads.products')
  products(@Ctx() ctx: AuthContext): Promise<Out<'ads.products'>> {
    return this.orders.products(ctx.businessId)
  }
}
