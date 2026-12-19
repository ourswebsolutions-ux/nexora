// Writes docs/api/openapi.json from the shared contract (npm run openapi -w @nexora/server).
import { mkdirSync, writeFileSync } from 'node:fs'
import { buildOpenApi } from '../src/system/openapi'

const out = new URL('../../../docs/api/', import.meta.url)
mkdirSync(out, { recursive: true })
writeFileSync(new URL('openapi.json', out), JSON.stringify(buildOpenApi(), null, 2) + '\n')
console.log('wrote docs/api/openapi.json')
