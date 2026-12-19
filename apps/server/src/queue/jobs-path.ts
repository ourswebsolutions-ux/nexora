import { fileURLToPath } from 'node:url'

/**
 * Where the jobs module lives, for Sidequest's manual job resolution:
 * - development (tsx, running TypeScript in src/): src/queue/jobs/index.ts
 * - production (bundled into dist/): dist/jobs.js
 */
export function jobsFilePath(entryUrl: string): string {
  const fromSource = entryUrl.endsWith('.ts')
  return fileURLToPath(new URL(fromSource ? './queue/jobs/index.ts' : './jobs.js', entryUrl))
}
