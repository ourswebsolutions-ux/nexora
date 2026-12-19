import { Job } from 'sidequest'

/**
 * Jobs for the queue tests. Sidequest loads this file itself (native Node import with type
 * stripping), so it must stay plain: no decorators, enums or parameter properties.
 */
type Counts = Record<string, number>
const g = globalThis as unknown as { __nexoraJobRuns?: Counts }

export function runs(): Counts {
  g.__nexoraJobRuns ??= {}
  return g.__nexoraJobRuns
}

export class CountJob extends Job {
  async run(tag: string): Promise<string> {
    const c = runs()
    c[tag] = (c[tag] ?? 0) + 1
    await new Promise((r) => setTimeout(r, 15))
    return tag
  }
}

/** Fails on its first attempt, succeeds on the retry. */
export class FlakyJob extends Job {
  async run(tag: string): Promise<string> {
    const c = runs()
    c[tag] = (c[tag] ?? 0) + 1
    if (c[tag] < 2) throw new Error('temporary failure')
    return 'recovered'
  }
}
