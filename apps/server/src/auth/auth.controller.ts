import { Controller, Inject, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { AuthService } from './auth.service'
import { Ctx } from './auth.guard'
import { Public, Requires } from './permissions'
import { SessionsService, type AuthContext } from './sessions.service'

@Controller()
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SessionsService) private readonly sessions: SessionsService
  ) {}

  @Public()
  @Endpoint('auth.status')
  status(@Req() req: Request): Promise<Out<'auth.status'>> {
    return this.auth.status(req.auth)
  }

  @Public()
  @Endpoint('auth.setup')
  setup(@Input() input: In<'auth.setup'>, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Out<'auth.setup'>> {
    return this.auth.setup(input, req, res)
  }

  @Public()
  @Endpoint('auth.login')
  login(@Input() input: In<'auth.login'>, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Out<'auth.login'>> {
    return this.auth.login(input, req, res)
  }

  /** Public so an expired session can still clear its cookie. */
  @Public()
  @Endpoint('auth.logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Out<'auth.logout'>> {
    return this.auth.logout(req.auth, req, res)
  }

  @Requires('security:manage')
  @Endpoint('auth.changePassword')
  changePassword(@Ctx() ctx: AuthContext, @Input() input: In<'auth.changePassword'>, @Req() req: Request): Promise<Out<'auth.changePassword'>> {
    return this.auth.changePassword(ctx, input, req)
  }

  @Endpoint('auth.sessions')
  list(@Ctx() ctx: AuthContext): Promise<Out<'auth.sessions'>> {
    return this.sessions.list(ctx.userId, ctx.sessionId)
  }

  @Requires('security:manage')
  @Endpoint('auth.revokeOtherSessions')
  revokeOthers(@Ctx() ctx: AuthContext, @Req() req: Request): Promise<Out<'auth.revokeOtherSessions'>> {
    return this.auth.revokeOthers(ctx, req)
  }

  @Public()
  @Endpoint('auth.forgotPassword')
  forgot(@Input() input: In<'auth.forgotPassword'>, @Req() req: Request): Promise<Out<'auth.forgotPassword'>> {
    return this.auth.forgotPassword(input, req)
  }

  @Public()
  @Endpoint('auth.resetPassword')
  reset(@Input() input: In<'auth.resetPassword'>, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Out<'auth.resetPassword'>> {
    return this.auth.resetPassword(input, req, res)
  }
}
