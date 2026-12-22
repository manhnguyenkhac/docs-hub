// Measurement-only Worker for `npm run measure:cpu -w @docs-hub/hub` (wrangler.measure.jsonc).
// It runs the GitHub App client against the in-process fake GitHub API so that a V8 CPU
// profile of one request contains only CPU work. Never deployed, never imported by worker/index.ts.

import { env } from 'cloudflare:workers'
import { createDb, type Db } from '@docs-hub/db'
import { Hono } from 'hono'
import { z } from 'zod'
import { createGitHubApp, type GitHubApp } from '../github/app.ts'
import { createAppJwt, importAppPrivateKey } from '../github/app-jwt.ts'
import { createMemoryKvCache, type KvCache } from '../lib/kv-cache.ts'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'
import { createFakeGitHubApi, type FakeGitHubApi, generateTestAppKey } from '../test/fake-github-api.ts'
import { AUTH_PREPARE, AUTH_SCENARIOS, type AuthSetup, setupAuth } from './auth-scenarios.ts'
import { BACKUP_PREPARE, BACKUP_SCENARIOS, type BackupSetup, setupBackup } from './backup-scenarios.ts'
import { PUBLISH_SCENARIOS, type PublishSetup, setupPublish } from './publish-scenarios.ts'
import { setupWebhook, WEBHOOK_PREPARE, WEBHOOK_SCENARIOS, type WebhookSetup } from './webhook-scenarios.ts'

const APP_ID = '1'
const INSTALLATION_ID = '1'
const REF_PATH = '/repos/octo-org/example-repo/git/ref/heads/main'

interface Setup {
  pem: string
  fake: FakeGitHubApi
  sharedCache: KvCache
  db: Db
  importedKey: CryptoKey
  app: GitHubApp
  auth: AuthSetup
  webhook: WebhookSetup
  publish: PublishSetup
  backup: BackupSetup
}

let setup: Setup | undefined

function newApp(s: Pick<Setup, 'pem' | 'fake'>, cache: KvCache): GitHubApp {
  return createGitHubApp({
    appId: APP_ID,
    installationId: INSTALLATION_ID,
    privateKeyPem: s.pem,
    cache,
    fetch: s.fake.fetch,
  })
}

const SCENARIOS: Record<string, (s: Setup) => Promise<unknown>> = {
  'jwt-cold': async (s) => createAppJwt(APP_ID, await importAppPrivateKey(s.pem), Date.now()),
  'jwt-warm': (s) => createAppJwt(APP_ID, s.importedKey, Date.now()),
  'token-cold': (s) => newApp(s, createMemoryKvCache()).installationToken(),
  'token-kv-hit': (s) => newApp(s, s.sharedCache).installationToken(),
  // A new isolate reading the sealed token from the D1 kv_cache table (the production path).
  'token-d1-hit': (s) => newApp(s, createD1KvCache(s.db)).installationToken(),
  'token-memory-hit': (s) => s.app.installationToken(),
  'request-warm': async (s) => (await s.app.request(REF_PATH)).json(),
  'request-401-retry': async (s) => {
    s.fake.revokeAllTokens()
    return (await s.app.request(REF_PATH)).json()
  },
  ...Object.fromEntries(Object.entries(AUTH_SCENARIOS).map(([name, run]) => [name, (s: Setup) => run(s.auth)])),
  ...Object.fromEntries(Object.entries(WEBHOOK_SCENARIOS).map(([name, run]) => [name, (s: Setup) => run(s.webhook)])),
  ...Object.fromEntries(Object.entries(BACKUP_SCENARIOS).map(([name, run]) => [name, (s: Setup) => run(s.backup)])),
  ...Object.fromEntries(Object.entries(PUBLISH_SCENARIOS).map(([name, run]) => [name, (s: Setup) => run(s.publish)])),
}

const RepeatSchema = z.coerce.number().int().min(1).max(200)

const app = new Hono()

app.get('/health', (c) => c.text('ok'))
app.get('/scenarios', (c) => c.json(Object.keys(SCENARIOS)))

app.post('/setup', async (c) => {
  const key = await generateTestAppKey()
  const fake = createFakeGitHubApi({
    appId: APP_ID,
    installationId: INSTALLATION_ID,
    publicKey: key.publicKey,
    now: () => Date.now(),
  })
  const sharedCache = createMemoryKvCache()
  // The tables come from packages/db/migrations: measure-cpu.mjs applies them to the temp D1 before wrangler dev
  // starts (tests apply them in worker/test/apply-migrations.ts).
  const db = createDb(env.DB)
  const base = {
    pem: key.privateKeyPem,
    fake,
    sharedCache,
    db,
    importedKey: await importAppPrivateKey(key.privateKeyPem),
  }
  // The persistent client keeps its memory token across scenario requests, like getGitHubApp does.
  const auth = await setupAuth(db)
  const s: Setup = {
    ...base,
    app: newApp(base, sharedCache),
    auth,
    webhook: await setupWebhook(db),
    publish: setupPublish(auth),
    backup: setupBackup(db, auth),
  }
  await s.app.installationToken()
  await newApp(base, createD1KvCache(db)).installationToken()
  setup = s
  return c.json({ ok: true })
})

// Unprofiled work a scenario needs before its profiled request (e.g. sign-ins started for auth-callback); the script
// calls it before every batch, and it is a no-op for the other scenarios.
const PREPARE: Record<string, (s: Setup, repeat: number) => Promise<void>> = {
  ...Object.fromEntries(
    Object.entries(AUTH_PREPARE).map(([name, run]) => [name, (s: Setup, repeat: number) => run(s.auth, repeat)]),
  ),
  ...Object.fromEntries(
    Object.entries(WEBHOOK_PREPARE).map(([name, run]) => [name, (s: Setup, repeat: number) => run(s.webhook, repeat)]),
  ),
  ...Object.fromEntries(
    Object.entries(BACKUP_PREPARE).map(([name, run]) => [name, (s: Setup, repeat: number) => run(s.backup, repeat)]),
  ),
}

app.post('/prepare/:name', async (c) => {
  if (!setup) return c.json({ error: 'call POST /setup first' }, 409)
  const name = c.req.param('name')
  if (!SCENARIOS[name]) return c.json({ error: 'unknown scenario' }, 404)
  const repeat = RepeatSchema.safeParse(c.req.query('repeat') ?? '1')
  if (!repeat.success) return c.json({ error: 'repeat must be an integer from 1 to 200' }, 400)
  await PREPARE[name]?.(setup, repeat.data)
  return c.json({ scenario: name, prepared: Boolean(PREPARE[name]) })
})

app.post('/scenario/:name', async (c) => {
  if (!setup) return c.json({ error: 'call POST /setup first' }, 409)
  const name = c.req.param('name')
  const scenario = SCENARIOS[name]
  if (!scenario) return c.json({ error: 'unknown scenario' }, 404)
  const repeat = RepeatSchema.safeParse(c.req.query('repeat') ?? '1')
  if (!repeat.success) return c.json({ error: 'repeat must be an integer from 1 to 200' }, 400)
  for (let i = 0; i < repeat.data; i++) await scenario(setup)
  return c.json({ scenario: name, repeat: repeat.data, ok: true })
})

export default app
