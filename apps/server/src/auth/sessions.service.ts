import { createHash, randomBytes } from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import type { Prisma, Role } from '@nexora/db'
import { bytes } from '@nexora/db'
import type { SessionInfo } from '@nexora/shared'
import type { CookieOptions, Request, Response } from 'express'
import type { Config } from '../config/env'
import { CONFIG, PrismaService } from '../core/providers'

export interface AuthContext {
  sessionId: string
  userId: string
  businessId: string
  role: Role
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext
  }
}

const TOUCH_EVERY_MS = 5 * 60_000

export const hashToken = (token: string): Uint8Array<ArrayBuffer> => bytes(createHash('sha256').update(token, 'utf8').digest())

/**
 * Server-side sessions. The browser holds a random 256-bit token in an httpOnly cookie; the
 * database holds only its SHA-256, so a database leak doesn't hand out sessions. Sessions end
 * after SESSION_DAYS, after SESSION_IDLE_DAYS without use, on sign-out, on password change or
 * reset, and with "sign out other devices".
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: Config
  ) {}

  /** `__Host-` makes browsers refuse the cookie unless it is Secure, host-only and Path=/. */
  get cookieName(): string {
    return this.config.cookieSecure ? '__Host-nexora_session' : 'nexora_session'
  }

  private cookieOptions(maxAgeMs?: number): CookieOptions {
    return { httpOnly: true, secure: this.config.cookieSecure, sameSite: 'lax', path: '/', ...(maxAgeMs ? { maxAge: maxAgeMs } : {}) }
  }

  tokenFrom(req: Request): string | null {
    const v = (req.cookies as Record<string, unknown> | undefined)?.[this.cookieName]
    return typeof v === 'string' && v.length >= 32 && v.length <= 128 ? v : null
  }

  /** Creates the session row. Call setCookie() once the surrounding transaction has committed. */
  async issue(userId: string, req: Request, tx?: Prisma.TransactionClient): Promise<{ id: string; token: string }> {
    const token = randomBytes(32).toString('base64url')
    const maxAge = this.config.SESSION_DAYS * 86_400_000
    const s = await (tx ?? this.db).session.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        userAgent: String(req.headers['user-agent'] ?? '').slice(0, 255),
        ip: (req.ip ?? '').slice(0, 45),
        expiresAt: new Date(Date.now() + maxAge)
      }
    })
    return { id: s.id, token }
  }

  setCookie(res: Response, token: string): void {
    res.cookie(this.cookieName, token, this.cookieOptions(this.config.SESSION_DAYS * 86_400_000))
  }

  clearCookie(res: Response): void {
    res.clearCookie(this.cookieName, this.cookieOptions())
  }

  /** Resolves a cookie token to a live session, refreshing its last-seen time now and then. */
  async resolve(token: string): Promise<AuthContext | null> {
    const now = new Date()
    const s = await this.db.session.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { id: true, businessId: true, role: true } } } })
    if (!s || s.revokedAt || s.expiresAt <= now) return null
    if (now.getTime() - s.lastSeenAt.getTime() > this.config.SESSION_IDLE_DAYS * 86_400_000) return null
    if (now.getTime() - s.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
      await this.db.session.update({ where: { id: s.id }, data: { lastSeenAt: now } })
    }
    return { sessionId: s.id, userId: s.user.id, businessId: s.user.businessId, role: s.user.role }
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } })
  }

  async revokeAll(userId: string, exceptSessionId?: string, tx?: Prisma.TransactionClient): Promise<number> {
    const r = await (tx ?? this.db).session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date() }
    })
    return r.count
  }

  async list(userId: string, currentSessionId: string): Promise<SessionInfo[]> {
    const idleCutoff = new Date(Date.now() - this.config.SESSION_IDLE_DAYS * 86_400_000)
    const rows = await this.db.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() }, lastSeenAt: { gt: idleCutoff } },
      orderBy: { lastSeenAt: 'desc' },
      take: 50
    })
    return rows.map((s) => ({
      id: s.id,
      device: describeDevice(s.userAgent),
      location: s.ip || null,
      lastActiveAt: s.lastSeenAt.toISOString(),
      current: s.id === currentSessionId
    }))
  }
}

/** "Chrome on Windows"-style label from a user agent (no third-party parser needed for this). */
export function describeDevice(ua: string): string {
  if (!ua) return 'Unknown device'
  if (/NEXORA-Desktop|Tauri/i.test(ua)) return 'NEXORA desktop app'
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null
  if (browser && os) return `${browser} on ${os}`
  return browser ?? os ?? 'Unknown device'
}
