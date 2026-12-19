import type { NestExpressApplication } from '@nestjs/platform-express'
import { generateMasterKey } from '@nexora/vault'
import pino from 'pino'
import request from 'supertest'
import { createApiApp } from '../../src/app'
import { loadConfig, type Config } from '../../src/config/env'
import { PrismaService } from '../../src/core/providers'
import type { JobQueue, QueueStat } from '../../src/queue/job-queue'

export const ORIGIN = 'http://localhost:3000'
export const INTERNAL_TOKEN = 'test-internal-token-0123456789abcdef'

/** A database URL nothing listens on: for tests of layers that must work without MySQL. */
export const UNREACHABLE_DB = 'mysql://nexora:nothing@127.0.0.1:1/nexora'

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: UNREACHABLE_DB,
    NEXORA_MASTER_KEY: generateMasterKey(),
    PUBLIC_URL: ORIGIN,
    INTERNAL_TOKEN,
    LOG_LEVEL: 'silent',
    ...env
  })
}

/** Records enqueues instead of touching a queue database. */
export class FakeQueue implements JobQueue {
  readonly enqueued: { job: string; args: unknown[] }[] = []
  async enqueue(job: { name: string }, args: unknown[]) {
    this.enqueued.push({ job: job.name, args })
    return { duplicate: false, id: this.enqueued.length }
  }
  async schedule() {}
  async cancel() {}
  async stats(): Promise<QueueStat[]> {
    return [{ name: 'messages', waiting: 0, running: 0, failed: 0, completed: 0 }]
  }
}

export interface TestApp {
  app: NestExpressApplication
  config: Config
  db: PrismaService
  http: ReturnType<typeof request>
  /** A cookie-keeping client, like one browser. */
  browser: () => ReturnType<typeof request.agent>
  close: () => Promise<void>
}

export async function startApp(env: Record<string, string> = {}): Promise<TestApp> {
  const config = testConfig(env)
  const app = await createApiApp(config, pino({ level: 'silent' }), new FakeQueue())
  const server = app.getHttpServer()
  return {
    app,
    config,
    db: app.get(PrismaService),
    http: request(server),
    browser: () => request.agent(server).set('origin', ORIGIN),
    close: () => app.close()
  }
}
