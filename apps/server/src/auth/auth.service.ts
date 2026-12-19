import { randomBytes } from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation } from '@nexora/db'
import type { AuthStatus } from '@nexora/shared'
import type { Request, Response } from 'express'
import { AuditService } from '../audit/audit.service'
import type { Config } from '../config/env'
import type { In, Out } from '../core/contract'
import { conflict, invalid, tooMany, unauthenticated } from '../core/errors'
import { CONFIG, PrismaService } from '../core/providers'
import { MailerService } from './mailer.service'
import { burnVerify, hashPassword, verifyPassword } from './password'
import { RateLimitService } from './rate-limit.service'
import { SessionsService, hashToken, type AuthContext } from './sessions.service'

const SETUP_KEY = 'setup'
const LOCK_AFTER = 5
const LOCK_MINUTES = 15
const RESET_MINUTES = 30
const MIN = 60_000
const WRONG = 'That email and password don’t match.'

/**
 * Owner authentication (decision D1): one account, created by the first-run setup. After setup
 * there is no sign-up. Sign-in is rate-limited per IP and per e-mail and the account locks for
 * 15 minutes after 5 wrong passwords.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MailerService) private readonly mailer: MailerService
  ) {}

  async status(auth: AuthContext | undefined): Promise<AuthStatus> {
    const setup = await this.db.systemSetting.findUnique({ where: { key: SETUP_KEY } })
    const mode = this.config.mode
    if (!setup) return { setupRequired: true, authenticated: false, owner: null, mode }
    if (!auth) return { setupRequired: false, authenticated: false, owner: null, mode }
    const user = await this.db.user.findUnique({ where: { id: auth.userId }, select: { name: true, email: true } })
    return { setupRequired: false, authenticated: !!user, owner: user, mode }
  }

  async setup(input: In<'auth.setup'>, req: Request, res: Response): Promise<Out<'auth.setup'>> {
    if (await this.db.systemSetting.findUnique({ where: { key: SETUP_KEY } })) throw conflict('NEXORA is already set up. Sign in instead.')
    await this.limit(`setup:ip:${req.ip}`, 10, 15 * MIN)
    const passwordHash = await hashPassword(input.password)
    let session: { id: string; token: string }
    try {
      session = await this.db.$transaction(async (tx) => {
        // The primary key on this row makes setup happen exactly once, even with two requests at the same moment.
        await tx.systemSetting.create({ data: { key: SETUP_KEY, value: { completedAt: new Date().toISOString() } } })
        const business = await tx.business.create({
          data: { name: input.businessName, currency: input.currency.toUpperCase(), timezone: input.timezone, country: input.country.toUpperCase() }
        })
        const user = await tx.user.create({
          data: { businessId: business.id, email: input.email.toLowerCase(), name: input.ownerName, passwordHash, role: 'OWNER' }
        })
        await this.audit.record({ action: 'auth.setup', businessId: business.id, userId: user.id, req }, tx)
        return this.sessions.issue(user.id, req, tx)
      })
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('NEXORA is already set up. Sign in instead.')
      throw e
    }
    this.sessions.setCookie(res, session.token)
    return { setupRequired: false, authenticated: true, owner: { name: input.ownerName, email: input.email.toLowerCase() }, mode: this.config.mode }
  }

  async login(input: In<'auth.login'>, req: Request, res: Response): Promise<Out<'auth.login'>> {
    const email = input.email.toLowerCase()
    await this.limit(`login:ip:${req.ip}`, 30, 15 * MIN)
    await this.limit(`login:email:${email}`, 15, 15 * MIN)
    const user = await this.db.user.findUnique({ where: { email } })
    if (!user) {
      await burnVerify(input.password)
      await this.audit.record({ action: 'auth.login_failed', target: email, meta: { reason: 'unknown_email' }, req })
      throw invalid(WRONG)
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / MIN)
      throw tooMany(`Too many wrong passwords. For your safety, sign-in is paused for ${minutes} more minute${minutes === 1 ? '' : 's'}.`, minutes * 60)
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) {
      const updated = await this.db.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } } })
      const locked = updated.failedLogins >= LOCK_AFTER
      if (locked) await this.db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * MIN) } })
      await this.audit.record({ action: locked ? 'auth.locked' : 'auth.login_failed', businessId: user.businessId, userId: user.id, req })
      if (locked) throw tooMany(`Too many wrong passwords. For your safety, sign-in is paused for ${LOCK_MINUTES} minutes.`, LOCK_MINUTES * 60)
      throw invalid(WRONG)
    }
    await this.db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } })
    const session = await this.sessions.issue(user.id, req)
    this.sessions.setCookie(res, session.token)
    await this.audit.record({ action: 'auth.login', businessId: user.businessId, userId: user.id, req })
    return { setupRequired: false, authenticated: true, owner: { name: user.name, email: user.email }, mode: this.config.mode }
  }

  async logout(auth: AuthContext | undefined, req: Request, res: Response): Promise<Out<'auth.logout'>> {
    if (auth) {
      await this.sessions.revoke(auth.sessionId)
      await this.audit.record({ action: 'auth.logout', businessId: auth.businessId, userId: auth.userId, req })
    }
    this.sessions.clearCookie(res)
    return { ok: true }
  }

  async changePassword(auth: AuthContext, input: In<'auth.changePassword'>, req: Request): Promise<Out<'auth.changePassword'>> {
    await this.limit(`password:user:${auth.userId}`, 10, 15 * MIN)
    const user = await this.db.user.findUnique({ where: { id: auth.userId } })
    if (!user) throw unauthenticated()
    if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
      await this.audit.record({ action: 'auth.password_change_failed', businessId: auth.businessId, userId: auth.userId, req })
      throw invalid('Your current password is not correct.', { currentPassword: 'Not correct' })
    }
    if (input.currentPassword === input.newPassword) throw invalid('Choose a password you haven’t used here before.', { newPassword: 'Same as the current one' })
    const passwordHash = await hashPassword(input.newPassword)
    await this.db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } })
      const ended = await this.sessions.revokeAll(user.id, auth.sessionId, tx)
      await this.audit.record({ action: 'auth.password_changed', businessId: auth.businessId, userId: auth.userId, meta: { otherSessionsEnded: ended }, req }, tx)
    })
    return { ok: true }
  }

  async revokeOthers(auth: AuthContext, req: Request): Promise<Out<'auth.revokeOtherSessions'>> {
    const ended = await this.sessions.revokeAll(auth.userId, auth.sessionId)
    await this.audit.record({ action: 'auth.sessions_revoked', businessId: auth.businessId, userId: auth.userId, meta: { ended }, req })
    return { ok: true }
  }

  /**
   * The answer is the same whether or not the e-mail belongs to the owner. With e-mail set up, a
   * link is sent; without it, the person running the server creates one with the CLI.
   */
  async forgotPassword(input: In<'auth.forgotPassword'>, req: Request): Promise<Out<'auth.forgotPassword'>> {
    await this.limit(`forgot:ip:${req.ip}`, 5, 60 * MIN)
    const delivery = this.mailer.enabled ? 'email' : 'command'
    await this.audit.record({ action: 'auth.reset_requested', target: input.email.toLowerCase(), meta: { delivery }, req })
    if (!this.mailer.enabled) return { ok: true, delivery }
    const user = await this.db.user.findUnique({ where: { email: input.email.toLowerCase() } })
    if (user) {
      const perEmail = await this.limits.hit(`forgot:email:${user.email}`, 3, 60 * MIN)
      if (perEmail.allowed) {
        const link = await this.createResetLink(user.id, req.ip ?? '')
        await this.mailer.sendPasswordReset(user.email, link, RESET_MINUTES)
      }
    }
    return { ok: true, delivery }
  }

  /** One-time link valid for 30 minutes. Earlier unused links stop working. */
  async createResetLink(userId: string, requestedIp = ''): Promise<string> {
    const token = randomBytes(32).toString('base64url')
    await this.db.$transaction([
      this.db.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
      this.db.passwordResetToken.create({ data: { userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + RESET_MINUTES * MIN), requestedIp: requestedIp.slice(0, 45) } })
    ])
    // The token goes after "#": browsers never send it to a server, so it stays out of access logs.
    return `${this.config.PUBLIC_URL.replace(/\/$/, '')}/reset-password/#token=${token}`
  }

  async resetPassword(input: In<'auth.resetPassword'>, req: Request, res: Response): Promise<Out<'auth.resetPassword'>> {
    await this.limit(`reset:ip:${req.ip}`, 10, 15 * MIN)
    const expired = 'This reset link has expired or was already used. Ask for a new one.'
    const row = await this.db.passwordResetToken.findUnique({ where: { tokenHash: hashToken(input.token) }, include: { user: true } })
    if (!row || row.usedAt || row.expiresAt <= new Date()) throw invalid(expired)
    const passwordHash = await hashPassword(input.newPassword)
    const session = await this.db.$transaction(async (tx) => {
      // Claim the token atomically: if two requests race, only one gets count === 1.
      const claimed = await tx.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } })
      if (claimed.count !== 1) throw invalid(expired)
      await tx.user.update({ where: { id: row.userId }, data: { passwordHash, passwordChangedAt: new Date(), failedLogins: 0, lockedUntil: null } })
      const ended = await this.sessions.revokeAll(row.userId, undefined, tx)
      await this.audit.record({ action: 'auth.password_reset', businessId: row.user.businessId, userId: row.userId, meta: { sessionsEnded: ended }, req }, tx)
      return this.sessions.issue(row.userId, req, tx)
    })
    this.sessions.setCookie(res, session.token)
    return { setupRequired: false, authenticated: true, owner: { name: row.user.name, email: row.user.email }, mode: this.config.mode }
  }

  private async limit(key: string, max: number, windowMs: number): Promise<void> {
    const r = await this.limits.hit(key, max, windowMs)
    if (!r.allowed) throw tooMany('Too many attempts. Please wait a few minutes and try again.', r.retryAfter)
  }
}
