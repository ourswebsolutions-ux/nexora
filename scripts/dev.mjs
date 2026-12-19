#!/usr/bin/env node
/**
 * `npm run dev`: the whole of NEXORA for development, in one terminal.
 *
 * 1. Makes sure the database answers. The development MySQL in the home folder is started when
 *    it is installed (npm run db:start); otherwise it asks you to start yours.
 * 2. Applies new database migrations (prisma migrate deploy: never resets or deletes data).
 * 3. Runs the api (4000), the worker and the web app (3100) together, each line labelled.
 *
 * Ctrl+C stops all three. Nothing here stops programs it didn't start.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENV_FILE = path.join(ROOT, 'apps/server/.env')
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text)
const say = (text) => console.log(`${paint('1;35', '[nexora]')} ${text}`)
const fail = (text) => {
  console.error(`${paint('1;31', '[nexora]')} ${text}`)
  process.exit(1)
}

/** Whether something accepts connections at host:port (within 1.5 s). */
const answers = (host, port) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port })
    const done = (ok) => {
      s.destroy()
      resolve(ok)
    }
    s.setTimeout(1500, () => done(false))
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
  })

// ------------------------------------------------------------------ settings
if (!existsSync(ENV_FILE)) {
  fail(`apps/server/.env is missing. Create it first:
    cp apps/server/.env.example apps/server/.env
    npm run cli -- generate-master-key      (paste the output into NEXORA_MASTER_KEY)
  then run npm run dev again. Details: docs/OPERATIONS.md section 2.`)
}
const env = Object.fromEntries(
  readFileSync(ENV_FILE, 'utf8')
    .split('\n')
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')])
)
let db
try {
  db = new URL(env.DATABASE_URL)
} catch {
  fail('DATABASE_URL in apps/server/.env is missing or not a valid mysql:// address.')
}
const dbHost = db.hostname
const dbPort = Number(db.port || 3306)
const apiPort = Number(env.PORT || 4000)
const webPort = 3100

// ------------------------------------------------------------------ database
if (!(await answers(dbHost, dbPort))) {
  const homeMysql = path.join(process.env.NEXORA_MYSQL_HOME || path.join(os.homedir(), '.local/share/nexora/mysql'), 'server/bin/mysqld')
  if (['127.0.0.1', 'localhost'].includes(dbHost) && existsSync(homeMysql)) {
    say('Starting the development database…')
    const r = spawnSync('bash', [path.join(ROOT, 'infra/scripts/local-mysql.sh'), 'start'], { stdio: 'inherit' })
    if (r.status !== 0) fail('The database did not start (see above).')
  } else {
    fail(`Nothing answers at ${dbHost}:${dbPort} (DATABASE_URL). Start your database first: npm run db:up (Docker) or npm run db:start.`)
  }
}

// ------------------------------------------------------------------ ports
for (const [name, port] of [['api', apiPort], ['web app', webPort]]) {
  if (await answers('127.0.0.1', port)) fail(`Port ${port} (${name}) is already in use, perhaps by an earlier npm run dev. Stop that first.`)
}

// ------------------------------------------------------------------ migrations
say('Applying new database migrations (never deletes data)…')
const migrate = spawnSync(NPM, ['run', 'db:migrate', '--silent'], { cwd: ROOT, stdio: 'inherit' })
if (migrate.status !== 0) fail('Migrations failed (see above). Nothing was started.')

// ------------------------------------------------------------------ processes
const PROCESSES = [
  { name: 'api', tint: '36', args: ['run', 'dev', '-w', '@nexora/server'] },
  { name: 'worker', tint: '33', args: ['run', 'dev:worker', '-w', '@nexora/server'] },
  { name: 'web', tint: '32', args: ['run', 'dev', '-w', '@nexora/web'] }
]
const width = Math.max(...PROCESSES.map((p) => p.name.length))
const children = []
let stopping = false

for (const p of PROCESSES) {
  // Each in its own process group, so stopping reaches npm, tsx and node beneath it.
  const child = spawn(NPM, [...p.args, '--silent'], { cwd: ROOT, detached: process.platform !== 'win32', env: { ...process.env, FORCE_COLOR: color ? '1' : '0' } })
  const label = paint(p.tint, `[${p.name}]`.padEnd(width + 2))
  for (const stream of [child.stdout, child.stderr]) {
    let rest = ''
    stream.on('data', (chunk) => {
      const lines = (rest + chunk.toString()).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) process.stdout.write(`${label} ${line}\n`)
    })
    stream.on('end', () => rest && process.stdout.write(`${label} ${rest}\n`))
  }
  child.on('exit', (code, signal) => {
    if (!stopping) say(`${p.name} stopped (${signal ?? `code ${code}`}). The others keep running; press Ctrl+C to stop everything.`)
    child.exited = true
    if (stopping && children.every((c) => c.exited)) process.exit(0)
  })
  children.push(child)
}

say(`Starting the api, the worker and the web app. Open ${paint('1', `http://localhost:${webPort}`)} — Ctrl+C stops everything.`)

const signalAll = (signal) => {
  for (const c of children) {
    if (c.exited) continue
    try {
      if (process.platform === 'win32') c.kill(signal)
      else process.kill(-c.pid, signal)
    } catch {
      /* already gone */
    }
  }
}
const stop = () => {
  if (stopping) {
    signalAll('SIGKILL')
    process.exit(1)
  }
  stopping = true
  say('Stopping…')
  signalAll('SIGTERM')
  setTimeout(() => {
    signalAll('SIGKILL')
    process.exit(0)
  }, 10_000).unref()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
