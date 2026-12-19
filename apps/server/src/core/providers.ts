import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common'
import { PrismaClient, mysqlAdapter } from '@nexora/db'
import { Vault, keyringFromConfig } from '@nexora/vault'
import pino, { type Logger } from 'pino'
import type { Config } from '../config/env'

/** DI tokens. The server avoids emitDecoratorMetadata: every injection names its token. */
export const CONFIG = Symbol('CONFIG')
export const LOGGER = Symbol('LOGGER')
export const VAULT = Symbol('VAULT')

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(CONFIG) config: Config) {
    super({ adapter: mysqlAdapter(config.DATABASE_URL) })
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect()
  }
}

export function createLogger(config: Pick<Config, 'LOG_LEVEL' | 'production'>): Logger {
  return pino({
    level: config.LOG_LEVEL,
    // Defence in depth: these keys are never logged, even if code passes them by mistake.
    redact: {
      paths: ['password', '*.password', 'newPassword', '*.newPassword', 'currentPassword', 'token', '*.token', 'credentials', '*.credentials', 'cookie', '*.cookie', 'authorization', '*.authorization', 'req.headers.cookie', 'req.headers.authorization'],
      censor: '[redacted]'
    },
    transport: config.production ? undefined : { target: 'pino-pretty', options: { singleLine: true, translateTime: 'HH:MM:ss' } }
  })
}

export const coreProviders = (config: Config, logger: Logger) => [
  { provide: CONFIG, useValue: config },
  { provide: LOGGER, useValue: logger },
  { provide: VAULT, useValue: new Vault(keyringFromConfig(config.NEXORA_MASTER_KEY, config.NEXORA_MASTER_KEY_VERSION, config.NEXORA_PREVIOUS_KEYS)) },
  PrismaService
]
