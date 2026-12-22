// Serves sample apps behind the real gate for e2e/gate.spec.ts: prepare-site builds the deployments, the real
// migrations and a seed fill a local D1, and `wrangler pages dev` runs one deployment per access level and one with
// data sync.
// Run directly with Node's type stripping: node e2e/gate/server.ts. Loopback only; everything it writes is in
// apps/gate/.wrangler/e2e (gitignored) and starts empty on every run.
import { type ChildProcess, spawn } from 'node:child_process'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { prepareSite } from '../../apps/gate/src/build/prepare-site.ts'
import { hashPassword, sha256Hex } from '../../packages/shared/src/gate.ts'
import { SYNC_EXCLUDE_PREFIX } from '../../packages/shared/src/sync-exclude.ts'
import { GATE_E2E_PORT, GATE_HUB_URL, GATE_PAGES, GATE_PASSWORD, GATE_SECRETS, GATE_TOKENS } from './constants.ts'

const ROOT = path.resolve(import.meta.dirname, '../..')
const GATE_DIR = path.join(ROOT, 'apps/gate')
const WORK_DIR = path.join(GATE_DIR, '.wrangler/e2e')
const SEEDED_STATE = path.join(WORK_DIR, 'state')
const binary = (name: string) =>
  path.join(path.dirname(createRequire(import.meta.url).resolve(`${name}/package.json`)), `bin/${name}.js`)
/** Built here and not taken from apps/gate/dist, which can be old or just being written by another server. */
const SYNC_SCRIPT_DIR = path.join(WORK_DIR, 'client')
const START_TIMEOUT_MS = 90_000

const children: ChildProcess[] = []

function start(name: 'wrangler' | 'vite', args: string[]): ChildProcess {
  return spawn(process.execPath, [binary(name), ...args], {
    cwd: GATE_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  })
}

async function run(name: 'wrangler' | 'vite', args: string[]): Promise<void> {
  const child = start(name, args)
  const code = await new Promise((resolve) => child.once('exit', resolve))
  if (code !== 0) throw new Error(`${name} ${args.slice(0, 3).join(' ')} failed with exit code ${code}`)
}

async function seedSql(): Promise<string> {
  const { hash, salt } = await hashPassword(GATE_PASSWORD, GATE_SECRETS.PASSWORD_PEPPER)
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  const link = async (token: string, expiresAt: number, revokedAt: number | 'NULL') =>
    `INSERT INTO share_links (slug, token_hash, label, expires_at, revoked_at)
     VALUES ('${GATE_PAGES.link.slug}', '${await sha256Hex(token)}', 'Link thử', ${expiresAt}, ${revokedAt});`
  // The private page gets no row: that is what private means.
  return [
    `INSERT INTO page_access (slug, visibility, password_hash, password_salt)
     VALUES ('${GATE_PAGES.password.slug}', 'password', '${hash}', '${salt}');`,
    `INSERT INTO page_access (slug, visibility) VALUES ('${GATE_PAGES.link.slug}', 'link');`,
    `INSERT INTO pages (slug, title, type, project, status, sync)
     VALUES ('${GATE_PAGES.sync.slug}', 'Trang đồng bộ', 'app', 'thu', 'active', 1);`,
    // What the hub notes for a page that syncs and excludes nothing.
    `INSERT INTO kv_cache (key, value)
     VALUES ('${SYNC_EXCLUDE_PREFIX}${GATE_PAGES.sync.slug}', '{"names":[],"fingerprint":""}');`,
    await link(GATE_TOKENS.active, now + day, 'NULL'),
    await link(GATE_TOKENS.revoked, now + day, now),
    await link(GATE_TOKENS.expired, now - 1000, 'NULL'),
  ].join('\n')
}

async function startPage(slug: string, origin: string): Promise<void> {
  const sync = slug === GATE_PAGES.sync.slug
  const siteDir = path.join(WORK_DIR, slug, 'site')
  const stateDir = path.join(WORK_DIR, slug, 'state')
  await prepareSite({
    siteDir: path.join(ROOT, 'e2e/fixtures', sync ? 'sync-app' : 'gate-app'),
    outDir: siteDir,
    slug,
    commit: '0'.repeat(40),
    meta: { entry: 'index.html', spa: false, sync },
    syncScriptPath: path.join(SYNC_SCRIPT_DIR, 'sync.js'),
  })
  // A database per server: two workerd processes must not share one SQLite file.
  await cp(SEEDED_STATE, stateDir, { recursive: true })
  const child = start('wrangler', [
    ...['pages', 'dev', siteDir, '--ip', '127.0.0.1', '--port', new URL(origin).port],
    ...['--persist-to', stateDir, '--show-interactive-dev-session=false'],
    // Bindings on the command line win over this machine's own gate secrets, if there are any.
    ...Object.entries({ ...GATE_SECRETS, HUB_URL: GATE_HUB_URL }).flatMap((pair) => ['-b', pair.join('=')]),
  ])
  children.push(child)
  child.once('exit', (code) => {
    console.error(`wrangler pages dev for ${slug} stopped (exit code ${code})`)
    process.exit(1)
  })
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    const response = await fetch(`${origin}/`, { redirect: 'manual' }).catch(() => null)
    if (response && response.status < 500) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${slug} did not start within ${START_TIMEOUT_MS / 1000} s`)
}

process.on('exit', () => {
  for (const child of children) child.kill()
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))

await rm(WORK_DIR, { recursive: true, force: true })
await mkdir(WORK_DIR, { recursive: true })
const seedFile = path.join(WORK_DIR, 'seed.sql')
await writeFile(seedFile, await seedSql())
const local = ['docs-hub-db', '--local', '--persist-to', SEEDED_STATE]
await run('wrangler', ['d1', 'migrations', 'apply', ...local])
await run('wrangler', ['d1', 'execute', ...local, '--file', seedFile])
await run('vite', ['build', '--outDir', SYNC_SCRIPT_DIR])
await Promise.all(Object.values(GATE_PAGES).map(({ slug, origin }) => startPage(slug, origin)))

createServer((_request, response) => response.end('ok')).listen(GATE_E2E_PORT, '127.0.0.1', () => {
  console.log(`gate test pages are up, health on http://127.0.0.1:${GATE_E2E_PORT}`)
})
