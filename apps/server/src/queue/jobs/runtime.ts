import type { PrismaClient } from '@nexora/db'
import type { Type } from '@nestjs/common'
import type { Logger } from 'pino'
import type { EventsService } from '../../events/events.service'

/**
 * Sidequest creates job instances itself, so jobs reach the worker's services through this
 * registry, set once when the worker starts (jobs run in the same process: runner "inline").
 */
export interface JobRuntime {
  db: PrismaClient
  log: Logger
  events: EventsService
  /** The worker's services (Nest application context). */
  get<T>(token: Type<T> | symbol): T
}

let current: JobRuntime | null = null

export function setJobRuntime(r: JobRuntime | null): void {
  current = r
}

export function jobRuntime(): JobRuntime {
  if (!current) throw new Error('Job runtime is not initialised: jobs only run inside the NEXORA worker.')
  return current
}
