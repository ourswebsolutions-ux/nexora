import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { AuthService } from '../../src/auth/auth.service'
import { hashToken } from '../../src/auth/sessions.service'
import { ORIGIN, startApp, type TestApp } from '../support/app'
import { createTestDatabase, hasDatabase, schemaDrift, type TestDatabase } from '../support/db'

const OWNER = { businessName: 'Lumen Home', ownerName: 'Sam Owner', email: 'Owner@Lumen.example', password: 'correct horse battery', currency: 'usd', timezone: 'Europe/London', country: 'gb' }

describe.skipIf(!hasDatabase)('authentication (MySQL)', () => {
  let db: TestDatabase
  let t: TestApp
  beforeAll(async () => {
    db = await createTestDatabase()
    t = await startApp({ DATABASE_URL: db.url })
  })
  afterAll(async () => {
    await t?.close()
    await db?.drop()
  })

  test('migrations produce exactly the schema in schema.prisma', () => {
    const r = schemaDrift(db.url)
    expect(r.clean, r.output).toBe(true)
  })

  test('before setup: status says so and nothing else is reachable', async () => {
    const s = await t.http.get('/api/v1/auth/status')
    expect(s.body).toEqual({ setupRequired: true, authenticated: false, owner: null, mode: 'local' })
    expect((await t.http.get('/api/v1/business')).status).toBe(401)
  })

  // Both requests use the same owner, so later tests don't depend on which one wins the race.
  test('first-run setup creates the owner once, even when two requests race', async () => {
    const a = t.browser()
    const b = t.browser()
    const [ra, rb] = await Promise.all([a.post('/api/v1/auth/setup').send(OWNER), b.post('/api/v1/auth/setup').send({ ...OWNER, businessName: 'Second Try' })])
    const statuses = [ra.status, rb.status].sort()
    expect(statuses).toEqual([200, 409])
    expect(await t.db.user.count()).toBe(1)
    expect(await t.db.business.count()).toBe(1)
    const winner = ra.status === 200 ? ra : rb
    expect(winner.body.authenticated).toBe(true)
    const cookie = String(winner.headers['set-cookie'])
    expect(cookie).toMatch(/nexora_session=/)
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    // Normalised on the way in.
    const biz = await t.db.business.findFirstOrThrow()
    expect([biz.currency, biz.country]).toEqual(['USD', 'GB'])
  })

  test('the password is stored as an argon2id hash and the session token only as a SHA-256', async () => {
    const user = await t.db.user.findFirstOrThrow()
    expect(user.passwordHash).toMatch(/^\$argon2id\$/)
    expect(user.passwordHash).not.toContain(OWNER.password)
    const sessions = await t.db.session.findMany()
    for (const s of sessions) expect(s.tokenHash.length).toBe(32)
  })

  test('setup is closed afterwards', async () => {
    const r = await t.browser().post('/api/v1/auth/setup').send({ ...OWNER, email: 'late@lumen.example' })
    expect(r.status).toBe(409)
  })

  test('sign in, use the session, sign out', async () => {
    const me = t.browser()
    const login = await me.post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: OWNER.password })
    expect(login.status).toBe(200)
    expect(login.body.owner).toEqual({ name: OWNER.ownerName, email: 'owner@lumen.example' })
    expect((await me.get('/api/v1/business')).status).toBe(200)
    const list = await me.get('/api/v1/auth/sessions')
    expect(list.body.some((s: { current: boolean }) => s.current)).toBe(true)
    expect((await me.post('/api/v1/auth/logout').send({})).status).toBe(200)
    expect((await me.get('/api/v1/business')).status).toBe(401)
  })

  test('wrong password and unknown email get the same answer', async () => {
    const wrong = await t.browser().post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: 'not the password' })
    const unknown = await t.browser().post('/api/v1/auth/login').send({ email: 'nobody@lumen.example', password: 'not the password' })
    expect(wrong.status).toBe(400)
    expect(unknown.status).toBe(400)
    expect(wrong.body.error.message).toBe(unknown.body.error.message)
  })

  test('an expired or revoked session is refused', async () => {
    const me = t.browser()
    await me.post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: OWNER.password })
    const latest = await t.db.session.findFirstOrThrow({ orderBy: { createdAt: 'desc' } })
    await t.db.session.update({ where: { id: latest.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
    expect((await me.get('/api/v1/business')).status).toBe(401)
  })

  test('changing the password ends other sessions but keeps this one', async () => {
    const phone = t.browser()
    const laptop = t.browser()
    await phone.post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: OWNER.password })
    await laptop.post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: OWNER.password })
    const bad = await laptop.post('/api/v1/auth/password').send({ currentPassword: 'wrong wrong wrong', newPassword: 'a brand new passphrase' })
    expect(bad.status).toBe(400)
    const ok = await laptop.post('/api/v1/auth/password').send({ currentPassword: OWNER.password, newPassword: 'a brand new passphrase' })
    expect(ok.status).toBe(200)
    expect((await laptop.get('/api/v1/business')).status).toBe(200)
    expect((await phone.get('/api/v1/business')).status).toBe(401)
    OWNER.password = 'a brand new passphrase'
  })

  test('forgot password: same answer for any email, no account discovery', async () => {
    const known = await t.browser().post('/api/v1/auth/password/forgot').send({ email: 'owner@lumen.example' })
    const unknown = await t.browser().post('/api/v1/auth/password/forgot').send({ email: 'nobody@lumen.example' })
    expect(known.body).toEqual({ ok: true, delivery: 'command' })
    expect(unknown.body).toEqual(known.body)
  })

  test('reset link: works once, signs out everywhere, then signs in', async () => {
    const other = t.browser()
    await other.post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: OWNER.password })
    const user = await t.db.user.findFirstOrThrow()
    const link = await t.app.get(AuthService).createResetLink(user.id, 'test')
    expect(link).toMatch(/^http:\/\/localhost:3000\/reset-password\/#token=/)
    const token = link.split('#token=')[1]!
    // Only the hash is stored.
    expect(await t.db.passwordResetToken.count({ where: { tokenHash: hashToken(token) } })).toBe(1)

    const me = t.browser()
    const short = await me.post('/api/v1/auth/password/reset').send({ token, newPassword: 'short' })
    expect(short.status).toBe(400)
    const [r1, r2] = await Promise.all([
      me.post('/api/v1/auth/password/reset').send({ token, newPassword: 'reset passphrase one' }),
      t.browser().post('/api/v1/auth/password/reset').send({ token, newPassword: 'reset passphrase two' })
    ])
    expect([r1.status, r2.status].sort()).toEqual([200, 400])
    expect((await other.get('/api/v1/business')).status).toBe(401)
    const used = r1.status === 200 ? 'reset passphrase one' : 'reset passphrase two'
    const again = await t.browser().post('/api/v1/auth/password/reset').send({ token, newPassword: 'reset passphrase three' })
    expect(again.status).toBe(400)
    expect((await t.browser().post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: used })).status).toBe(200)
    OWNER.password = used
  })

  test('five wrong passwords pause sign-in, even with the right password', async () => {
    for (let i = 0; i < 4; i++) {
      const r = await t.browser().post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: `guess number ${i}` })
      expect(r.status).toBe(400)
    }
    const fifth = await t.browser().post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: 'guess number 5' })
    expect(fifth.status).toBe(429)
    expect(fifth.headers['retry-after']).toBeDefined()
    const right = await t.browser().post('/api/v1/auth/login').send({ email: 'owner@lumen.example', password: OWNER.password })
    expect(right.status).toBe(429)
    await t.db.user.updateMany({ data: { lockedUntil: null, failedLogins: 0 } })
  })

  test('sign-in attempts are rate limited per address', async () => {
    await t.db.rateLimitBucket.deleteMany()
    let limited = 0
    for (let i = 0; i < 17; i++) {
      const r = await t.http.post('/api/v1/auth/login').set('origin', ORIGIN).send({ email: 'someone@else.example', password: 'whatever' })
      if (r.status === 429) limited++
    }
    expect(limited).toBeGreaterThanOrEqual(2)
    await t.db.rateLimitBucket.deleteMany()
  })

  test('security events are in the audit log, without secrets', async () => {
    const actions = (await t.db.auditLog.findMany({ select: { action: true } })).map((a) => a.action)
    for (const a of ['auth.setup', 'auth.login', 'auth.login_failed', 'auth.locked', 'auth.password_changed', 'auth.password_reset']) expect(actions).toContain(a)
    const all = JSON.stringify(await t.db.auditLog.findMany())
    expect(all).not.toContain(OWNER.password)
    expect(all).not.toContain('reset passphrase')
  })
})
