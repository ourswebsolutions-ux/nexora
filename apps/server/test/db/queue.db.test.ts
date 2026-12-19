import { fileURLToPath } from 'node:url'
import { createPrismaClient, type PrismaClient } from '@nexora/db'
import pino from 'pino'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { runOnce } from '../../src/queue/idempotency'
import { SidequestQueue } from '../../src/queue/sidequest-queue'
import { adminConnection, createTestDatabase, hasDatabase, TEST_DATABASE_URL, withDatabase, type TestDatabase } from '../support/db'
import { CountJob, FlakyJob, runs } from '../support/test-jobs'

async function until(check: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('timed out waiting for the condition')
}

describe.skipIf(!hasDatabase)('idempotency: runOnce (MySQL)', () => {
  let db: TestDatabase
  let prisma: PrismaClient
  let businessId = ''
  beforeAll(async () => {
    db = await createTestDatabase()
    prisma = createPrismaClient(db.url)
    businessId = (await prisma.business.create({ data: { name: 'Lumen', currency: 'USD', timezone: 'UTC', country: 'US' } })).id
  })
  afterAll(async () => {
    await prisma?.$disconnect()
    await db?.drop()
  })

  test('ten simultaneous attempts perform the action once', async () => {
    let effects = 0
    const attempt = () =>
      runOnce(prisma, { businessId, key: 'orders.confirmation', idempotencyKey: 'confirm:order-1:1', summary: 'Confirm order #1001' }, async () => {
        effects++
        await new Promise((r) => setTimeout(r, 50))
        return { sent: true }
      })
    const results = await Promise.all(Array.from({ length: 10 }, attempt))
    expect(effects).toBe(1)
    expect(results.filter((r) => r.status === 'done')).toHaveLength(1)
    expect(results.every((r) => ['done', 'already_done', 'in_doubt'].includes(r.status))).toBe(true)
    expect((await attempt()).status).toBe('already_done')
    expect(effects).toBe(1)
  })

  test('a known failure may be retried, exactly once at a time', async () => {
    const input = { businessId, key: 'orders.confirmation', idempotencyKey: 'confirm:order-2:1', summary: 'Confirm order #1002' }
    await expect(runOnce(prisma, input, async () => Promise.reject(new Error('provider said no')))).rejects.toThrow('provider said no')
    const failed = await prisma.automationRun.findFirstOrThrow({ where: { idempotencyKey: input.idempotencyKey } })
    expect(failed.status).toBe('failed')
    let effects = 0
    const results = await Promise.all([1, 2, 3].map(() => runOnce(prisma, input, async () => ++effects)))
    expect(effects).toBe(1)
    expect(results.filter((r) => r.status === 'done')).toHaveLength(1)
    const row = await prisma.automationRun.findFirstOrThrow({ where: { idempotencyKey: input.idempotencyKey } })
    expect(row.status).toBe('succeeded')
    expect(row.attempts).toBe(2)
  })

  test('the same key in another business is a different action', async () => {
    const other = (await prisma.business.create({ data: { name: 'Other', currency: 'USD', timezone: 'UTC', country: 'US' } })).id
    const r = await runOnce(prisma, { businessId: other, key: 'orders.confirmation', idempotencyKey: 'confirm:order-1:1', summary: 'x' }, async () => 'ok')
    expect(r.status).toBe('done')
  })
})

describe.skipIf(!hasDatabase)('job queue: Sidequest on MySQL', () => {
  let jobsDbName = ''
  let queue: SidequestQueue
  beforeAll(async () => {
    jobsDbName = `nexora_jobs_t_${Date.now().toString(36)}`
    const admin = await adminConnection()
    await admin.query(`CREATE DATABASE \`${jobsDbName}\``)
    await admin.end()
    queue = await SidequestQueue.start({
      url: withDatabase(TEST_DATABASE_URL, jobsDbName),
      runJobs: true,
      jobsFilePath: fileURLToPath(new URL('../support/test-jobs.ts', import.meta.url)),
      logLevel: 'error',
      log: pino({ level: 'silent' })
    })
  })
  afterAll(async () => {
    await SidequestQueue.stop().catch(() => undefined)
    const admin = await adminConnection()
    await admin.query(`DROP DATABASE IF EXISTS \`${jobsDbName}\``)
    await admin.end()
  })

  test('every job runs exactly once, across concurrent slots', async () => {
    const tags = Array.from({ length: 30 }, (_, i) => `job-${i}`)
    await Promise.all(tags.map((tag) => queue.enqueue(CountJob, [tag], { queue: 'messages' })))
    await until(() => tags.every((t) => runs()[t] === 1))
    await new Promise((r) => setTimeout(r, 500))
    expect(tags.map((t) => runs()[t])).toEqual(tags.map(() => 1))
  })

  test('a duplicate enqueue is refused while the first is pending', async () => {
    const first = await queue.enqueue(CountJob, ['unique-1'], { queue: 'reports', unique: true, delayMs: 60_000 })
    const second = await queue.enqueue(CountJob, ['unique-1'], { queue: 'reports', unique: true, delayMs: 60_000 })
    expect(first.duplicate).toBe(false)
    expect(second.duplicate).toBe(true)
    if (!first.duplicate) await queue.cancel(first.id)
  })

  test('failed attempts are retried with backoff', async () => {
    await queue.enqueue(FlakyJob, ['flaky-1'], { queue: 'system', maxAttempts: 3 })
    await until(() => (runs()['flaky-1'] ?? 0) >= 2, 30_000)
    expect(runs()['flaky-1']).toBe(2)
  }, 40_000)

  test('queue counts are reported for system status', async () => {
    const stats = await queue.stats()
    expect(stats.map((s) => s.name)).toEqual(['messages', 'automations', 'shopify', 'meta', 'ai', 'reports', 'system'])
    expect(stats.find((s) => s.name === 'messages')!.completed).toBeGreaterThanOrEqual(30)
  })
})
