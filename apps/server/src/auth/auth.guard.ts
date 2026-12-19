import { Inject, Injectable, createParamDecorator, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Request } from 'express'
import type { Logger } from 'pino'
import { forbidden, unauthenticated } from '../core/errors'
import { LOGGER } from '../core/providers'
import { PERMISSION_META, PUBLIC_META, can, type Permission } from './permissions'
import { SessionsService, type AuthContext } from './sessions.service'

/**
 * Global guard: every route needs a valid session unless marked @Public, and the session's role
 * must hold the route's permission. Writes without a declared permission are refused.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true
    const req = ctx.switchToHttp().getRequest<Request>()
    const targets = [ctx.getHandler(), ctx.getClass()]
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_META, targets) ?? false

    const token = this.sessions.tokenFrom(req)
    if (token) req.auth = (await this.sessions.resolve(token)) ?? undefined
    if (isPublic) return true
    if (!req.auth) throw unauthenticated()

    const declared = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_META, targets)
    const isRead = req.method === 'GET' || req.method === 'HEAD'
    const needed: Permission | undefined = declared ?? (isRead ? 'business:read' : undefined)
    if (!needed) {
      this.log.error({ path: req.path, method: req.method }, 'write route without @Requires — refused')
      throw forbidden()
    }
    if (!can(req.auth.role, needed)) throw forbidden()
    return true
  }
}

/** The signed-in user's context. Only on routes that aren't @Public. */
export const Ctx = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<Request>().auth
  if (!auth) throw unauthenticated()
  return auth
})
