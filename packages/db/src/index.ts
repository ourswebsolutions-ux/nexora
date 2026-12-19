import { PrismaMariaDb } from '@prisma/adapter-mariadb'
import { PrismaClient } from './generated/client'

export * from './generated/client'

/**
 * Creates a Prisma client for MySQL 8.4 through the MariaDB driver adapter (which also serves
 * MySQL). `url` is a mysql:// URL. Times are exchanged as UTC.
 */
export function createPrismaClient(url: string, opts: { connectionLimit?: number } = {}): PrismaClient {
  return new PrismaClient({ adapter: mysqlAdapter(url, opts) })
}

/** The driver adapter on its own, for classes that extend PrismaClient. */
export function mysqlAdapter(url: string, opts: { connectionLimit?: number } = {}): PrismaMariaDb {
  const u = new URL(url)
  return new PrismaMariaDb({
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
    connectionLimit: opts.connectionLimit ?? 10,
    // Fail fast when the database is unreachable instead of hanging requests.
    connectTimeout: 3_000,
    acquireTimeout: 5_000,
    timezone: 'Z',
    // MySQL 8 defaults to caching_sha2_password; allow fetching the server key over plain TCP on
    // private networks (Docker). Use TLS (ssl=true in the URL) when the database is remote.
    allowPublicKeyRetrieval: true,
    ssl: u.searchParams.get('ssl') === 'true' ? { rejectUnauthorized: true } : undefined
  })
}

/** True when an error is a unique-constraint violation (Prisma P2002). */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2002'
}

/**
 * Prisma 7 types Bytes columns as Uint8Array<ArrayBuffer>; Node's Buffer may sit on a shared pool.
 * Copies into a standalone array (values here are small: hashes and ciphertexts).
 */
export function bytes(b: Uint8Array): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(b)
}

/**
 * True when an error means the database can't be reached (down, refused, pool timeout), as opposed
 * to a problem with the query. The api answers these with 503 instead of a generic 500.
 */
export function isDatabaseUnavailable(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false
  const err = e as { name?: string; code?: unknown; meta?: { driverAdapterError?: { cause?: { code?: unknown; cause?: unknown } } } }
  if (err.name === 'PrismaClientInitializationError') return true
  if (typeof err.code === 'string' && ['P1001', 'P1002', 'P1008', 'P1017'].includes(err.code)) return true
  const cause = err.meta?.driverAdapterError?.cause
  if (!cause) return false
  // 45028: the MariaDB/MySQL driver's "pool failed to retrieve a connection" (connect refused or timed out).
  if (cause.code === 45028 || cause.code === 45009 || cause.code === 45012) return true
  return /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|PROTOCOL_CONNECTION_LOST/.test(String(cause.cause ?? ''))
}

/** A short, secret-free reason for logs ("connect ECONNREFUSED 10.0.0.5:3306"). */
export function databaseErrorReason(e: unknown): string {
  const err = e as { message?: string; meta?: { driverAdapterError?: { cause?: { message?: unknown; cause?: unknown } } } }
  const cause = err?.meta?.driverAdapterError?.cause
  const text = String(cause?.cause ?? cause?.message ?? err?.message ?? e)
  return text.replace(/mysql:\/\/[^\s@]*@/g, 'mysql://***@').split('\n')[0]!.slice(0, 200)
}
