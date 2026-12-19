import 'reflect-metadata'
import { randomBytes } from 'node:crypto'
import { NestFactory } from '@nestjs/core'
import { generateMasterKey } from '@nexora/vault'
import { AuditService } from './audit/audit.service'
import { AuthService } from './auth/auth.service'
import { SessionsService } from './auth/sessions.service'
import { loadConfig } from './config/env'
import { createLogger, PrismaService } from './core/providers'
import { CredentialsService } from './integrations/credentials.service'
import { ServicesModule } from './modules'

/**
 * Operator commands, run on the server:
 *   npm run cli -- generate-master-key     print a new NEXORA_MASTER_KEY (needs no database)
 *   npm run cli -- generate-token          print a random INTERNAL_TOKEN
 *   npm run cli -- reset-password          print a one-time password-reset link for the owner
 *   npm run cli -- end-sessions            sign the owner out everywhere
 *   npm run cli -- rotate-keys             re-encrypt stored credentials with the current master key
 */
const HELP = `NEXORA server commands:
  generate-master-key   Print a new master key for NEXORA_MASTER_KEY
  generate-token        Print a random value for INTERNAL_TOKEN
  reset-password        Print a one-time password-reset link (valid 30 minutes)
  end-sessions          Sign the owner out on every device
  rotate-keys           Re-encrypt saved credentials with the current master key`

const command = process.argv[2]

if (command === 'generate-master-key') {
  console.log(generateMasterKey())
  process.exit(0)
}
if (command === 'generate-token') {
  console.log(randomBytes(32).toString('base64url'))
  process.exit(0)
}
if (!['reset-password', 'end-sessions', 'rotate-keys'].includes(command ?? '')) {
  console.log(HELP)
  process.exit(command ? 1 : 0)
}

const config = loadConfig()
const log = createLogger({ ...config, LOG_LEVEL: 'warn' })
const ctx = await NestFactory.createApplicationContext(ServicesModule.register(config, log), { logger: false })
const db = ctx.get(PrismaService)
const audit = ctx.get(AuditService)
let code = 0
try {
  const owner = await db.user.findFirst({ where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' } })
  if (command === 'reset-password') {
    if (!owner) throw new Error('No owner account yet: open NEXORA in a browser to finish setup.')
    const link = await ctx.get(AuthService).createResetLink(owner.id, 'cli')
    await audit.record({ action: 'auth.reset_link_created', businessId: owner.businessId, userId: owner.id, meta: { via: 'cli' } })
    console.log(`Password-reset link for ${owner.email} (valid 30 minutes, works once):\n${link}`)
  } else if (command === 'end-sessions') {
    if (!owner) throw new Error('No owner account yet.')
    const ended = await ctx.get(SessionsService).revokeAll(owner.id)
    await audit.record({ action: 'auth.sessions_revoked', businessId: owner.businessId, userId: owner.id, meta: { via: 'cli', ended } })
    console.log(`Signed out of ${ended} session(s).`)
  } else {
    const changed = await ctx.get(CredentialsService).rotateAll()
    if (owner) await audit.record({ action: 'credentials.rotated', businessId: owner.businessId, meta: { via: 'cli', changed } })
    console.log(`Re-encrypted ${changed} credential value(s) with key version ${config.NEXORA_MASTER_KEY_VERSION}.`)
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  code = 1
} finally {
  await ctx.close()
}
process.exit(code)
