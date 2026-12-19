import { Inject, Injectable } from '@nestjs/common'
import { tooMany } from '../core/errors'
import { PrismaService } from '../core/providers'

/**
 * Fixed-window counters in MySQL, so sign-in and reset limits survive restarts and can't be
 * bypassed by waiting for a deploy. One atomic upsert per hit; no Redis needed.
 */
@Injectable()
export class RateLimitService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** Counts a hit. Returns whether it is within the limit, and seconds until the window resets. */
  async hit(key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfter: number }> {
    const now = new Date()
    const cutoff = new Date(now.getTime() - windowMs)
    // Assignments run left to right: `count` is decided against the old window start.
    await this.db.$executeRaw`
      INSERT INTO RateLimitBucket (\`key\`, count, windowStart) VALUES (${key}, 1, ${now})
      ON DUPLICATE KEY UPDATE
        count = IF(windowStart < ${cutoff}, 1, count + 1),
        windowStart = IF(windowStart < ${cutoff}, ${now}, windowStart)`
    const row = await this.db.rateLimitBucket.findUnique({ where: { key } })
    const count = row?.count ?? 1
    const resetAt = (row?.windowStart ?? now).getTime() + windowMs
    return { allowed: count <= limit, retryAfter: Math.max(1, Math.ceil((resetAt - now.getTime()) / 1000)) }
  }

  /** Requests to an AI provider that a person starts: at most 30 a minute per business. */
  async ai(businessId: string): Promise<void> {
    const r = await this.hit(`ai:${businessId}`, 30, 60_000)
    if (!r.allowed) throw tooMany('That’s a lot of AI requests in a minute. Wait a moment and try again.', r.retryAfter)
  }

  async clear(key: string): Promise<void> {
    await this.db.rateLimitBucket.deleteMany({ where: { key } })
  }
}
