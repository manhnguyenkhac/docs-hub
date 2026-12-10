import { env } from 'cloudflare:workers'
import { createDb } from '@docs-hub/db'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'
import {
  createFakeGitHubApi,
  type FakeGitHubApi,
  generateTestAppKey,
  type TestAppKey,
} from '../test/fake-github-api.ts'
import { createGitHubApp, installationTokenCacheKey, TOKEN_REFRESH_MARGIN_MS } from './app.ts'

// The GitHub App client with the real D1 `kv_cache` adapter: the sealed token written by one isolate is reused by
// another (a fresh client with empty state stands for a new isolate) without signing a JWT or calling GitHub.

const APP_ID = '3003'
const INSTALLATION_ID = '4004'
const CACHE_KEY = installationTokenCacheKey(APP_ID, INSTALLATION_ID)

let appKey: TestAppKey
let fake: FakeGitHubApi
let clock: number
const now = () => clock

beforeAll(async () => {
  appKey = await generateTestAppKey()
})

beforeEach(async () => {
  clock = 1_700_000_000_000
  fake = createFakeGitHubApi({ appId: APP_ID, installationId: INSTALLATION_ID, publicKey: appKey.publicKey, now })
  await env.DB.prepare('DELETE FROM kv_cache WHERE key = ?').bind(CACHE_KEY).run()
})

const newIsolateApp = () =>
  createGitHubApp({
    appId: APP_ID,
    installationId: INSTALLATION_ID,
    privateKeyPem: appKey.privateKeyPem,
    cache: createD1KvCache(createDb(env.DB), { now }),
    fetch: fake.fetch,
    now,
  })

const readRow = () =>
  env.DB.prepare('SELECT value, expires_at FROM kv_cache WHERE key = ?')
    .bind(CACHE_KEY)
    .first<{ value: string; expires_at: number | null }>()

it('stores the minted token in kv_cache sealed, never in plaintext', async () => {
  const token = await newIsolateApp().installationToken()
  const row = await readRow()
  expect(row?.value).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  expect(row?.value).not.toContain(token)
  expect(row?.value).not.toContain('ghs_')
  expect(row?.expires_at).toBe(clock + 3_600_000 - TOKEN_REFRESH_MARGIN_MS)
})

it('a new isolate reuses the token from D1 without signing a JWT or calling GitHub', async () => {
  const token = await newIsolateApp().installationToken()
  expect(fake.requests).toHaveLength(1)
  const sign = vi.spyOn(crypto.subtle, 'sign')
  try {
    clock += 30 * 60_000
    expect(await newIsolateApp().installationToken()).toBe(token)
    expect(sign).not.toHaveBeenCalled()
  } finally {
    sign.mockRestore()
  }
  expect(fake.requests).toHaveLength(1)
})

it('mints again once the D1 entry reaches the refresh margin', async () => {
  await newIsolateApp().installationToken()
  clock += 3_600_000 - TOKEN_REFRESH_MARGIN_MS
  await newIsolateApp().installationToken()
  expect(fake.requests).toHaveLength(2)
})
