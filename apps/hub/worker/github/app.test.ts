import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryKvCache, type KvCache } from '../lib/kv-cache.ts'
import { deriveSealKey, seal, unseal } from '../lib/seal.ts'
import {
  createFakeGitHubApi,
  type FakeGitHubApi,
  generateTestAppKey,
  type TestAppKey,
  verifyRs256Jwt,
} from '../test/fake-github-api.ts'
import {
  createGitHubApp,
  type FetchLike,
  GITHUB_API_VERSION,
  type GitHubAppOptions,
  installationTokenCacheKey,
  TOKEN_REFRESH_MARGIN_MS,
} from './app.ts'
import { decodeAppPrivateKeyPem } from './app-jwt.ts'
import { GitHubApiError } from './errors.ts'

const APP_ID = '1001'
const INSTALLATION_ID = '2002'
const CACHE_KEY = `github:installation-token:${APP_ID}:${INSTALLATION_ID}`
const REF_PATH = '/repos/octo-org/example-repo/git/ref/heads/main'

interface SpyCache extends KvCache {
  calls: { get: number; put: number; delete: number }
  puts: { key: string; value: string; expiresAt: number | null }[]
}

function spyCache(inner: KvCache): SpyCache {
  const calls = { get: 0, put: 0, delete: 0 }
  const puts: SpyCache['puts'] = []
  return {
    calls,
    puts,
    get(key) {
      calls.get++
      return inner.get(key)
    },
    put(key, value, expiresAt) {
      calls.put++
      puts.push({ key, value, expiresAt })
      return inner.put(key, value, expiresAt)
    },
    delete(key) {
      calls.delete++
      return inner.delete(key)
    },
  }
}

let appKey: TestAppKey
let otherKey: TestAppKey

beforeAll(async () => {
  appKey = await generateTestAppKey()
  otherKey = await generateTestAppKey()
})

let clock: number
let fake: FakeGitHubApi
let cache: SpyCache
const now = () => clock

beforeEach(() => {
  clock = 1_700_000_000_000
  fake = createFakeGitHubApi({ appId: APP_ID, installationId: INSTALLATION_ID, publicKey: appKey.publicKey, now })
  cache = spyCache(createMemoryKvCache({ now }))
})

function makeApp(overrides: Partial<GitHubAppOptions> = {}) {
  return createGitHubApp({
    appId: APP_ID,
    installationId: INSTALLATION_ID,
    privateKeyPem: appKey.privateKeyPem,
    cache,
    fetch: fake.fetch,
    now,
    ...overrides,
  })
}

async function openCached(value: string, pem = appKey.privateKeyPem) {
  const key = await deriveSealKey(decodeAppPrivateKeyPem(pem), 'github-installation-token')
  const plaintext = await unseal(key, value, CACHE_KEY)
  return plaintext === null ? null : (JSON.parse(plaintext) as unknown)
}

describe('installationToken()', () => {
  it('mints a token with a valid app JWT and the GitHub headers', async () => {
    const token = await makeApp().installationToken()
    expect(token).toBe('ghs_fake_1')
    expect(fake.mintCount).toBe(1)
    const [mint] = fake.requests
    expect(mint?.method).toBe('POST')
    expect(mint?.url).toBe(`https://api.github.com/app/installations/${INSTALLATION_ID}/access_tokens`)
    expect(mint?.headers.accept).toBe('application/vnd.github+json')
    expect(mint?.headers['x-github-api-version']).toBe(GITHUB_API_VERSION)
    expect(mint?.headers['user-agent']).toBe('docs-hub')
    const jwt = mint?.headers.authorization?.replace(/^Bearer /, '') ?? ''
    const { payload } = await verifyRs256Jwt(jwt, appKey.publicKey)
    expect(payload.iss).toBe(APP_ID)
  })

  it('reuses the memory token without touching the cache or GitHub', async () => {
    const app = makeApp()
    await app.installationToken()
    const gets = cache.calls.get
    expect(await app.installationToken()).toBe('ghs_fake_1')
    expect(cache.calls.get).toBe(gets)
    expect(fake.mintCount).toBe(1)
    expect(fake.requests).toHaveLength(1)
  })

  it('a fresh instance reuses the token from the shared KvCache without signing or calling GitHub', async () => {
    await makeApp().installationToken()
    const sign = vi.spyOn(crypto.subtle, 'sign')
    try {
      expect(await makeApp().installationToken()).toBe('ghs_fake_1')
      expect(sign).not.toHaveBeenCalled()
    } finally {
      sign.mockRestore()
    }
    expect(fake.requests).toHaveLength(1)
  })

  it("stores {token, expiresAt} under github:installation-token:<appId>:<installationId>, expiring 5 minutes before GitHub's expires_at", async () => {
    expect(installationTokenCacheKey(APP_ID, INSTALLATION_ID)).toBe(CACHE_KEY)
    await makeApp().installationToken()
    expect(cache.puts).toHaveLength(1)
    const [put] = cache.puts
    const githubExpiry = clock + 3_600_000
    expect(put?.key).toBe(CACHE_KEY)
    expect(put?.expiresAt).toBe(githubExpiry - TOKEN_REFRESH_MARGIN_MS)
    expect(await openCached(put?.value ?? '')).toStrictEqual({ token: 'ghs_fake_1', expiresAt: githubExpiry })
  })

  it('never stores the token in plaintext: the cached value is AES-GCM sealed', async () => {
    const token = await makeApp().installationToken()
    const [put] = cache.puts
    expect(put?.value).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    expect(put?.value).not.toContain(token)
    expect(put?.value).not.toContain('ghs_')
    // Only the matching App private key opens it.
    expect(await openCached(put?.value ?? '', otherKey.privateKeyPem)).toBeNull()
  })

  it('treats a value sealed under another private key as a miss and mints', async () => {
    await makeApp().installationToken()
    const otherApp = makeApp({ privateKeyPem: otherKey.privateKeyPem })
    // The fake only trusts appKey, so minting with otherKey fails: proof that no cached value was used.
    await expect(otherApp.installationToken()).rejects.toThrow(GitHubApiError)
  })

  it('mints again once the refresh margin is reached', async () => {
    const app = makeApp()
    await app.installationToken()
    clock += 3_600_000 - TOKEN_REFRESH_MARGIN_MS
    expect(await app.installationToken()).toBe('ghs_fake_2')
    expect(fake.mintCount).toBe(2)
    expect(await openCached((await cache.get(CACHE_KEY)) ?? '')).toMatchObject({ token: 'ghs_fake_2' })
  })

  it('treats a corrupt cached value as a miss and overwrites it', async () => {
    for (const corrupt of ['not sealed', '{"token":"ghs_plain","expiresAt":9999999999999}', 'v1.AAAA.BBBB']) {
      await cache.put(CACHE_KEY, corrupt, clock + 3_600_000)
      const before = fake.mintCount
      await makeApp().installationToken()
      expect(fake.mintCount).toBe(before + 1)
      expect(await cache.get(CACHE_KEY)).not.toBe(corrupt)
    }
  })

  it('throws GitHubApiError(401) when GitHub rejects the app JWT, caches nothing and leaks neither the JWT nor PEM text', async () => {
    const error = await makeApp({ appId: '9999' })
      .installationToken()
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GitHubApiError)
    expect((error as GitHubApiError).status).toBe(401)
    const message = (error as Error).message
    expect(message).not.toMatch(/eyJ/)
    expect(message).not.toContain('PRIVATE KEY')
    expect(cache.calls.put).toBe(0)

    fake.failNextMint(500)
    const second = await makeApp()
      .installationToken()
      .catch((e: unknown) => e)
    expect((second as GitHubApiError).status).toBe(500)
    expect(cache.calls.put).toBe(0)
  })

  it('throws on a malformed token response and caches nothing', async () => {
    fake.respondWithMalformedToken()
    const error = await makeApp()
      .installationToken()
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GitHubApiError)
    expect((error as Error).message).toContain('unexpected body')
    expect(cache.calls.put).toBe(0)
  })

  it('still returns a minted token when the cache fails', async () => {
    const broken: KvCache = {
      get: () => Promise.reject(new Error('D1 down')),
      put: () => Promise.reject(new Error('D1 down')),
      delete: () => Promise.reject(new Error('D1 down')),
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await makeApp({ cache: broken }).installationToken()).toBe('ghs_fake_1')
      // One warning for the failed read and one for the failed write, neither with a secret or the error.
      expect(warn).toHaveBeenCalledTimes(2)
      const logged = JSON.stringify(warn.mock.calls)
      expect(logged).not.toContain('ghs_')
      expect(logged).not.toContain('D1 down')
      expect(logged).not.toContain('PRIVATE KEY')
    } finally {
      warn.mockRestore()
    }
  })

  it('mints when a validly sealed cached token is inside the refresh margin, even if the cache returns it', async () => {
    const key = await deriveSealKey(decodeAppPrivateKeyPem(appKey.privateKeyPem), 'github-installation-token')
    const stale = { token: 'ghs_stale', expiresAt: clock + 2 * 60_000 }
    // expiresAt null: the cache itself never expires it, so only the freshness check stops it.
    await cache.put(CACHE_KEY, await seal(key, JSON.stringify(stale), CACHE_KEY), null)
    expect(await makeApp().installationToken()).toBe('ghs_fake_1')
    expect(fake.mintCount).toBe(1)
  })
})

describe('request()', () => {
  it('sends the installation token with the GitHub headers and returns the JSON response', async () => {
    const res = await makeApp().request(REF_PATH)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ref: 'refs/heads/main', object: { type: 'commit' } })
    const call = fake.requests.at(-1)
    expect(call?.url).toBe(`https://api.github.com${REF_PATH}`)
    expect(call?.headers.authorization).toBe('Bearer ghs_fake_1')
    expect(call?.headers.accept).toBe('application/vnd.github+json')
    expect(call?.headers['x-github-api-version']).toBe(GITHUB_API_VERSION)
    expect(call?.headers['user-agent']).toBe('docs-hub')
  })

  it('allows dots inside path segments and in the query', async () => {
    const path = '/repos/octo-org/example-repo/contents/pages/p1/index.html?ref=v1.2'
    await makeApp().request(path)
    expect(fake.requests.at(-1)?.url).toBe(`https://api.github.com${path}`)
  })

  it('keeps a caller Accept header but overrides authorization', async () => {
    await makeApp().request(REF_PATH, {
      headers: { accept: 'application/vnd.github.raw+json', authorization: 'Bearer other' },
    })
    const call = fake.requests.at(-1)
    expect(call?.headers.accept).toBe('application/vnd.github.raw+json')
    expect(call?.headers.authorization).toBe('Bearer ghs_fake_1')
  })

  it('refreshes the token and retries once after a 401', async () => {
    const app = makeApp()
    await app.installationToken()
    fake.revokeAllTokens()
    const res = await app.request('/repos/octo-org/example-repo/git/blobs', { method: 'POST', body: 'hello' })
    expect(res.status).toBe(201)
    expect(fake.mintCount).toBe(2)
    expect(fake.requests.at(-1)?.headers.authorization).toBe('Bearer ghs_fake_2')
    expect(await openCached((await cache.get(CACHE_KEY)) ?? '')).toMatchObject({ token: 'ghs_fake_2' })
  })

  it('returns the second 401 without looping', async () => {
    const calls: string[] = []
    const always401: FetchLike = async (url, init) => {
      if (url.includes('/access_tokens')) return fake.fetch(url, init)
      calls.push(url)
      return new Response('{"message":"Bad credentials"}', { status: 401 })
    }
    const res = await makeApp({ fetch: always401 }).request(REF_PATH)
    expect(res.status).toBe(401)
    expect(calls).toHaveLength(2)
    expect(fake.mintCount).toBe(2)
  })

  it('retries a 401 with a newly minted token even when the cache delete fails', async () => {
    const stuck: KvCache = { ...cache, delete: () => Promise.reject(new Error('D1 down')) }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const app = makeApp({ cache: stuck })
      await app.installationToken()
      fake.revokeAllTokens()
      const res = await app.request(REF_PATH)
      expect(res.status).toBe(200)
      expect(fake.mintCount).toBe(2)
      expect(fake.requests.at(-1)?.headers.authorization).toBe('Bearer ghs_fake_2')
    } finally {
      warn.mockRestore()
    }
  })

  it('does not follow redirects with the token: a 3xx goes back to the caller', async () => {
    const redirects: RequestInit['redirect'][] = []
    const redirecting: FetchLike = async (url, init) => {
      if (url.includes('/access_tokens')) return fake.fetch(url, init)
      redirects.push(init.redirect)
      return new Response(null, { status: 302, headers: { location: 'https://codeload.example/archive' } })
    }
    const res = await makeApp({ fetch: redirecting }).request('/repos/octo-org/example-repo/tarball/main', {
      redirect: 'follow',
    })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://codeload.example/archive')
    expect(redirects).toStrictEqual(['manual'])
  })

  it('does not retry a ReadableStream body after a 401 but clears the cached token', async () => {
    const app = makeApp()
    await app.installationToken()
    fake.revokeAllTokens()
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data'))
        controller.close()
      },
    })
    const res = await app.request('/repos/octo-org/example-repo/git/blobs', { method: 'POST', body })
    expect(res.status).toBe(401)
    expect(fake.mintCount).toBe(1)
    expect(await cache.get(CACHE_KEY)).toBeNull()
    expect(await app.installationToken()).toBe('ghs_fake_2')
  })

  it('refuses absolute URLs, //host, backslash URLs and paths without a leading slash before any fetch', async () => {
    const spy = vi.fn(fake.fetch)
    const app = makeApp({ fetch: spy })
    for (const path of [
      'https://evil.example/x',
      '//evil.example/x',
      '/\\evil.example/x',
      '\\\\evil.example\\x',
      // The URL parser strips tabs and newlines, which would turn these into //evil.example/x.
      '/\t/evil.example/x',
      '/\n/evil.example/x',
      // Dot segments would resolve to another endpoint on the same origin.
      '/repos/a/b/../c',
      '/repos/a/b/..',
      '/repos/a/./b',
      '/repos/a/b/%2e%2e/c',
      '/repos/a/b/.%2E/c',
      '/repos/a/b/%2E./c',
      '/repos/a/b/%2e?x=1',
      'repos/a/b',
      '',
    ]) {
      await expect(app.request(path)).rejects.toThrow(TypeError)
    }
    expect(spy).not.toHaveBeenCalled()
  })
})
