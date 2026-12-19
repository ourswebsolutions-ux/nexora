import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'

/**
 * Integration tests run against a real MySQL 8.4 when TEST_DATABASE_URL is set, e.g.
 *   TEST_DATABASE_URL=mysql://nexora:<password>@127.0.0.1:3306/nexora npm test -w @nexora/server
 * Only the server, user and password are used. The account must be allowed to CREATE and DROP
 * databases named nexora_* (the development MySQL grants this). Each test file gets a new database
 * named nexora_t_<random>, migrated with `prisma migrate deploy` (the same command production
 * runs), and dropped afterwards. Without the variable these tests are skipped, loudly.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? ''
export const hasDatabase = TEST_DATABASE_URL !== ''

if (!hasDatabase && !process.env.NEXORA_QUIET_SKIP) {
  process.stderr.write('\n⚠  TEST_DATABASE_URL is not set: database integration tests are SKIPPED (see apps/server/test/support/db.ts).\n\n')
}

const DB_PACKAGE = fileURLToPath(new URL('../../../../packages/db/', import.meta.url))

/** A server-level connection (no database selected) for CREATE/DROP DATABASE. */
export function adminConnection(): Promise<mysql.Connection> {
  const u = new URL(TEST_DATABASE_URL)
  return mysql.createConnection({ host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) })
}

export function withDatabase(url: string, name: string): string {
  const u = new URL(url)
  u.pathname = `/${name}`
  return u.toString()
}

export interface TestDatabase {
  url: string
  name: string
  drop: () => Promise<void>
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `nexora_t_${randomBytes(4).toString('hex')}`
  const admin = await adminConnection()
  try {
    await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
  } finally {
    await admin.end()
  }
  const url = withDatabase(TEST_DATABASE_URL, name)
  migrate(url)
  return {
    url,
    name,
    drop: async () => {
      const c = await adminConnection()
      try {
        await c.query(`DROP DATABASE IF EXISTS \`${name}\``)
      } finally {
        await c.end()
      }
    }
  }
}

/** Applies prisma/migrations exactly as deployment does. */
export function migrate(url: string): string {
  return execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: DB_PACKAGE, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', stdio: 'pipe' })
}

/** Exit code 0: the migrated database equals schema.prisma (2 would mean a missing migration). */
export function schemaDrift(url: string): { clean: boolean; output: string } {
  try {
    const output = execFileSync('npx', ['prisma', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code'], {
      cwd: DB_PACKAGE,
      env: { ...process.env, DATABASE_URL: url },
      encoding: 'utf8',
      stdio: 'pipe'
    })
    return { clean: true, output }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { clean: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` }
  }
}
