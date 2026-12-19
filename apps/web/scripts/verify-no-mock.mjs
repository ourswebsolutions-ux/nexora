// Fails the production build if any development sample data ended up in the static export.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const OUT = new URL('../out/', import.meta.url).pathname
const MARKERS = ['nexora.sample-data', 'Lumen Home', 'lumen-home.myshopify.com']

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (/\.(js|html|json|txt)$/.test(name)) yield p
  }
}

const hits = []
for (const f of files(OUT)) {
  const text = readFileSync(f, 'utf8')
  for (const m of MARKERS) if (text.includes(m)) hits.push(`${f.replace(OUT, 'out/')}: "${m}"`)
}
if (hits.length) {
  console.error('Sample data found in the production build:\n' + hits.join('\n'))
  process.exit(1)
}
console.log('✓ Production build contains no sample data.')
