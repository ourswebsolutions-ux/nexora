import type { Logger } from 'pino'

/**
 * An error nothing caught ends the process, as Node does by default, but first it is written to
 * the normal (redacted, JSON) log so it can be found later. Docker then starts a fresh process.
 */
export function logCrashes(log: Logger, name: 'api' | 'worker'): void {
  const crash = (kind: string) => (err: unknown) => {
    log.fatal({ err }, `${name} stopped: ${kind}`)
    log.flush()
    // A moment for a log transport (development) to write the line.
    setTimeout(() => process.exit(1), 100)
  }
  process.once('uncaughtException', crash('an error nothing caught'))
  process.once('unhandledRejection', crash('a failed promise nothing handled'))
}
