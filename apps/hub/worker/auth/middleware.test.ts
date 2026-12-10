import { env, exports } from 'cloudflare:workers'
import { createDb, session, user, verification } from '@docs-hub/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../index.ts'
import { CookieJar, type Handler, signIn, TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { createFakeGitHubOAuth, type FakeGitHubOAuth } from '../test/fake-github-oauth.ts'
import { SESSION_EXPIRES_IN_S, SESSION_UPDATE_AGE_S } from './auth.ts'
import { isPublicApiPath } from './middleware.ts'

const db = createDb(env.DB)
const owner = { id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu', avatar_url: 'https://avatars.test/u/1001' }
const worker: Handler = (request) => exports.default.fetch(request)

let github: FakeGitHubOAuth

beforeEach(async () => {
  await db.delete(user)
  await db.delete(verification)
  github = createFakeGitHubOAuth({ clientId: 'Iv-test-client', clientSecret: 'test-client-secret' })
  vi.stubGlobal('fetch', github.fetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function api(path: string, init: RequestInit & { jar?: CookieJar } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.jar) headers.set('Cookie', init.jar.header())
  return worker(new Request(`${TEST_HUB_ORIGIN}${path}`, { ...init, headers, redirect: 'manual' }))
}

async function signedInOwner(): Promise<CookieJar> {
  const { callback, jar } = await signIn(worker, github.issueCode(owner))
  expect(callback.status).toBe(302)
  return jar
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

describe('test bindings', () => {
  it('use the fake sign-in settings, never a local .dev.vars', () => {
    const bindings = env as unknown as Record<string, string>
    expect(bindings.BETTER_AUTH_URL).toBe(TEST_HUB_ORIGIN)
    expect(bindings.OWNER_GITHUB_ID).toBe('1001')
    expect(bindings.GITHUB_APP_CLIENT_ID).toBe('Iv-test-client')
  })
})

describe('isPublicApiPath', () => {
  it.each([
    ['GET', '/api/health'],
    ['HEAD', '/api/health'],
    ['GET', '/api/auth'],
    ['GET', '/api/auth/'],
    ['POST', '/api/auth/sign-in/social'],
    ['GET', '/api/auth/callback/github'],
    ['POST', '/api/github/webhook'],
  ])('%s %s is public', (method, path) => {
    expect(isPublicApiPath(method, path)).toBe(true)
  })

  it.each([
    ['POST', '/api/health'],
    ['DELETE', '/api/health'],
    ['GET', '/api'],
    ['GET', '/api/'],
    ['GET', '/api/me'],
    ['GET', '/api/auth-x'],
    ['GET', '/api/authx'],
    ['GET', '/api/healthz'],
    ['GET', '/api/health/x'],
    ['GET', '/api/Auth'],
    ['GET', '/api/github/webhook'],
    ['DELETE', '/api/github/webhook'],
    ['POST', '/api/github/webhook/'],
    ['POST', '/api/github/webhooks'],
    ['POST', '/api/github'],
  ])('%s %s needs the owner session', (method, path) => {
    expect(isPublicApiPath(method, path)).toBe(false)
  })
})

describe('/api/* while signed out', () => {
  it.each([
    ['GET', '/api/me'],
    ['GET', '/api/unknown'],
    ['GET', '/api/pages/p1'],
    ['POST', '/api/me'],
    ['DELETE', '/api/unknown'],
    // Look-alikes of the public paths stay protected.
    ['GET', '/api/auth-x'],
    ['GET', '/api/authx'],
    ['GET', '/api/healthz'],
    ['GET', '/api/health/x'],
    ['GET', '/api/auth%2F..%2Fme'],
    ['POST', '/api/health'],
    ['GET', '/api/github/webhook'],
    ['POST', '/api/github/webhook/'],
    ['POST', '/api/github/webhooks'],
  ])('%s %s answers 401', async (method, path) => {
    const response = await api(path, { method, headers: { Origin: TEST_HUB_ORIGIN } })
    expect(response.status).toBe(401)
    expect(await response.json()).toStrictEqual({ error: { code: 'unauthorized', message: 'Sign-in required' } })
  })

  it('keeps /api/health public', async () => {
    const response = await api('/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toStrictEqual({ ok: true })
  })
})

describe('/api/* with the owner session', () => {
  it('answers GET /api/me with the name and avatar only', async () => {
    const jar = await signedInOwner()
    const response = await api('/api/me', { jar })
    expect(response.status).toBe(200)
    expect(await response.json()).toStrictEqual({ name: 'Chủ sở hữu', image: 'https://avatars.test/u/1001' })
  })

  it('answers 404 JSON for an unknown route', async () => {
    const jar = await signedInOwner()
    const response = await api('/api/unknown', { jar })
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('not_found')
  })

  it('refuses a state-changing request without the hub Origin', async () => {
    const jar = await signedInOwner()
    const cases: Record<string, string>[] = [{}, { Origin: 'https://evil.test' }, { Origin: 'null' }]
    for (const headers of cases) {
      const response = await api('/api/me', { method: 'POST', headers, jar })
      expect(response.status).toBe(403)
      expect(await errorCode(response)).toBe('forbidden_origin')
    }
    expect((await api('/api/me', { method: 'POST', headers: { Origin: TEST_HUB_ORIGIN }, jar })).status).toBe(404)
  })

  it('refuses a tampered session cookie', async () => {
    const jar = await signedInOwner()
    const name = [...jar.values.keys()].find((n) => n.endsWith('session_token')) ?? ''
    const value = jar.values.get(name) ?? ''
    jar.values.set(name, `${value.slice(0, -2)}${value.endsWith('A') ? 'B' : 'A'}${value.slice(-1)}`)
    expect((await api('/api/me', { jar })).status).toBe(401)
  })

  it('refuses an expired session', async () => {
    const jar = await signedInOwner()
    await db.update(session).set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await api('/api/me', { jar })).status).toBe(401)
  })

  it('refuses a session whose user is not the configured owner', async () => {
    const jar = await signedInOwner()
    await db.update(user).set({ email: 'github-2002@docs-hub.invalid' })
    expect((await api('/api/me', { jar })).status).toBe(401)
  })

  it('forwards the refreshed session cookie once the session is a day old', async () => {
    const jar = await signedInOwner()
    const dayOld = Date.now() + (SESSION_EXPIRES_IN_S - SESSION_UPDATE_AGE_S - 60) * 1000
    await db.update(session).set({ expiresAt: new Date(dayOld) })
    const response = await api('/api/me', { jar })
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie().some((line) => /session_token=[^;]+/.test(line))).toBe(true)
    const [row] = await db.select().from(session)
    expect(row?.expiresAt.getTime()).toBeGreaterThan(dayOld + 60_000)
  })

  it('signs out: the session row is deleted and the cookie no longer works', async () => {
    const jar = await signedInOwner()
    const out = await api('/api/auth/sign-out', { method: 'POST', headers: { Origin: TEST_HUB_ORIGIN }, jar })
    expect(out.status).toBe(200)
    expect(await db.select().from(session)).toHaveLength(0)
    const stale = new CookieJar()
    for (const [name, value] of jar.values) stale.values.set(name, value)
    jar.store(out)
    expect((await api('/api/me', { jar })).status).toBe(401)
    expect((await api('/api/me', { jar: stale })).status).toBe(401)
  })
})

describe('/api/auth/*', () => {
  it.each([
    ['GET', '/api/auth/get-session'],
    ['GET', '/api/auth/list-accounts'],
    ['GET', '/api/auth/list-sessions'],
    ['GET', '/api/auth/ok'],
    ['GET', '/api/auth/error'],
    ['POST', '/api/auth/sign-up/email'],
    ['POST', '/api/auth/sign-in/email'],
    ['POST', '/api/auth/link-social'],
    ['POST', '/api/auth/get-access-token'],
    ['POST', '/api/auth/refresh-token'],
    ['POST', '/api/auth/update-user'],
    ['POST', '/api/auth/delete-user'],
    ['POST', '/api/auth/callback/github'],
    ['GET', '/api/auth/callback/google'],
  ])('%s %s is not exposed', async (method, path) => {
    const jar = await signedInOwner()
    const response = await api(path, {
      method,
      headers: { Origin: TEST_HUB_ORIGIN, 'Content-Type': 'application/json' },
      jar,
      body: method === 'POST' ? '{}' : undefined,
    })
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('not_found')
  })

  it('signs in through the Worker without touching other GitHub endpoints', async () => {
    await signedInOwner()
    expect(github.requests.map((r) => new URL(r.url).pathname)).toStrictEqual(['/login/oauth/access_token', '/user'])
  })
})

describe('API responses', () => {
  it('are never cached or sniffed, whatever answered them', async () => {
    const { callback, jar } = await signIn(worker, github.issueCode(owner))
    const responses = [
      callback,
      await api('/api/health'),
      await api('/api/me'),
      await api('/api/me', { jar }),
      await api('/api/unknown', { jar }),
      await api('/api/me', { method: 'POST', jar }),
      await api('/api/auth/sign-out', { method: 'POST', headers: { Origin: TEST_HUB_ORIGIN }, jar }),
    ]
    for (const response of responses) {
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    }
  })

  it('answer 500 JSON for an unexpected error and log only its name', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = createApp(() => {
      throw new TypeError('Failed query: select * from session where token = ? params: secret-token-value')
    })
    const response = await app.request(`${TEST_HUB_ORIGIN}/api/me`, {}, env)
    expect(response.status).toBe(500)
    expect(await response.json()).toStrictEqual({ error: { code: 'internal_error', message: 'Internal error' } })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(errors.mock.calls).toStrictEqual([['GET /api/me failed: TypeError']])
    errors.mockRestore()
  })
})

describe('without sign-in settings', () => {
  const app = createApp(() => ({ ok: false, reason: 'Sign-in is not configured: BETTER_AUTH_SECRET' }))
  const request = (path: string, init?: RequestInit) => app.request(`${TEST_HUB_ORIGIN}${path}`, init, env)

  it('keeps /api/health up and answers 503 for protected routes and the sign-in', async () => {
    expect((await request('/api/health')).status).toBe(200)
    const me = await request('/api/me')
    expect(me.status).toBe(503)
    expect(await errorCode(me)).toBe('auth_not_configured')
    const start = await request('/api/auth/sign-in/social', { method: 'POST', headers: { Origin: TEST_HUB_ORIGIN } })
    expect(start.status).toBe(503)
  })
})
