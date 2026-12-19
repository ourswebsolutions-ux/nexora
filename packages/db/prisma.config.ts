import { existsSync } from 'node:fs'
import { defineConfig } from 'prisma/config'

/**
 * DATABASE_URL: mysql://user:password@host:3306/nexora
 * Only migration commands need it; `prisma generate` works without a database.
 * In development it is read from apps/server/.env when not already set (Prisma 7 loads no .env).
 */
const serverEnv = new URL('../../apps/server/.env', import.meta.url)
if (!process.env.DATABASE_URL && existsSync(serverEnv)) process.loadEnvFile(serverEnv)

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' }
})
