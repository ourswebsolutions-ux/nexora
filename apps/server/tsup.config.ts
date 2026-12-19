import { defineConfig } from 'tsup'

/**
 * Bundles the api, worker, CLI and the Sidequest jobs file into dist/. Workspace packages
 * (@nexora/*) are TypeScript sources and are bundled in; every npm package stays external, including
 * the ones those workspace packages depend on (Prisma, the MariaDB driver), resolved from node_modules.
 * `splitting` keeps one shared module instance between the worker and the jobs file.
 */
export default defineConfig({
  entry: { 'main.api': 'src/main.api.ts', 'main.worker': 'src/main.worker.ts', cli: 'src/cli.ts', jobs: 'src/queue/jobs/index.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  splitting: true,
  sourcemap: true,
  clean: true,
  noExternal: [/^@nexora\//],
  external: [/^(?!@nexora\/)[^./]/]
})
