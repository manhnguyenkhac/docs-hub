import { env } from 'cloudflare:workers'
import { API_TOKEN_SCOPES, type ApiTokenScope, apiTokens, createDb, user } from '@docs-hub/db'
import { generateApiToken } from '@docs-hub/shared'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../index.ts'
import type { CookieJar } from '../test/auth-flow.ts'
import { callHub, errorCode, type HubRequest, hubRequest, issueToken, signInOwner } from '../test/hub-client.ts'
import { LAST_USED_INTERVAL_MS, TOKEN_ROUTES, tokenRouteOf } from './api-token.ts'
import { getAuthState } from './index.ts'
import { type AppEnv, isPublicApiPath, requireOwner } from './middleware.ts'

const db = createDb(env.DB)
let jar: CookieJar

beforeEach(async () => {
  await db.batch([db.delete(user), db.delete(apiTokens)])
  jar = await signInOwner()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Fills the parameters of a route pattern with values every route accepts in shape. */
function samplePath(pattern: string): string {
  return pattern
    .replace(':commit', 'a'.repeat(40))
    .replace(':sha', 'b'.repeat(40))
    .replace(':slug', 'cai-dat')
    .replace(/:[a-zA-Z]+(\{[^}]*\})?/g, '1')
    .replace(/\*$/, 'x')
}

/** The middleware alone, in front of a route that only says it was reached. */
const guarded = new Hono<AppEnv>()
guarded.use('/api/*', requireOwner(getAuthState))
guarded.all('*', (c) => c.json({ reached: true }))
const reach = (path: string, options?: HubRequest) => guarded.request(hubRequest(path, options), {}, env)

describe('authorization table', () => {
  it('lists the routes the docs give to each scope, and nothing else', () => {
    expect(TOKEN_ROUTES.map(({ method, path, scope }) => `${scope} ${method} ${path}`)).toEqual([
      'deploys:report POST /api/deploys',
      'pages:write GET /api/pages',
      'pages:write GET /api/pages/:slug/meta',
      'pages:write PUT /api/pages/:slug/meta',
      'pages:write GET /api/pages/:slug/versions',
      'pages:write GET /api/pages/:slug/versions/:commit/files',
      'pages:write POST /api/pages/:slug/restore',
      'pages:write GET /api/blobs/:sha',
      'pages:write POST /api/publish/blobs',
      'pages:write POST /api/publish/commit',
      'backup:read GET /api/backup',
      'backup:read GET /api/backup/snapshots/:id/chunks/:idx',
    ])
  })

  it.each(TOKEN_ROUTES.map((route) => [`${route.method} ${route.path}`, route] as const))(
    '%s: no auth, cookie, right token, wrong scope, revoked token',
    async (_name, { method, path: pattern, scope, tokenOnly }) => {
      const path = samplePath(pattern)
      const right = await issueToken(db, [scope])
      const wrong = await issueToken(
        db,
        API_TOKEN_SCOPES.filter((other) => other !== scope),
      )
      const revoked = await issueToken(db, [...API_TOKEN_SCOPES], { revokedAt: new Date() })

      expect((await reach(path, { method })).status).toBe(401)
      expect((await reach(path, { method, jar })).status).toBe(tokenOnly ? 401 : 200)
      expect((await reach(path, { method, token: right })).status).toBe(200)
      const refused = await reach(path, { method, token: wrong })
      expect(refused.status).toBe(403)
      expect(await errorCode(refused)).toBe('token_not_allowed')
      const ended = await reach(path, { method, token: revoked })
      expect(ended.status).toBe(401)
      expect(await errorCode(ended)).toBe('invalid_token')
      // A valid session sent along never helps a token that is not allowed.
      expect((await reach(path, { method, jar, token: wrong })).status).toBe(403)
      expect((await reach(path, { method, jar, token: revoked })).status).toBe(401)
    },
  )

  it('refuses a token with every scope on every other route of the hub', async () => {
    const token = await issueToken(db, [...API_TOKEN_SCOPES])
    const routes = createApp().routes.filter(
      ({ path, method }) => path.startsWith('/api/') && !path.startsWith('/api/auth') && method !== 'ALL',
    )
    const others = routes
      .map(({ method, path }) => ({ method, path: samplePath(path) }))
      .filter(({ method, path }) => !tokenRouteOf(method, path) && !isPublicApiPath(method, path))
    const names = others.map(({ method, path }) => `${method} ${path}`)
    expect(names).toEqual(
      expect.arrayContaining([
        'GET /api/me',
        'GET /api/tokens',
        'POST /api/tokens',
        'DELETE /api/tokens/1',
        'GET /api/pages/cai-dat/access',
        'PUT /api/pages/cai-dat/access',
        'POST /api/pages/cai-dat/access/password',
        'POST /api/pages/cai-dat/links',
        'DELETE /api/pages/cai-dat/links/1',
        'POST /api/pages/cai-dat/take-down',
        'POST /api/pages/cai-dat/put-back',
      ]),
    )
    for (const { method, path } of others) {
      const response = await callHub(path, { method, token, jar })
      expect(response.status, `${method} ${path}`).toBe(403)
      expect(await errorCode(response)).toBe('token_not_allowed')
    }
  })

  it.each([
    ['POST', '/api/pages'],
    ['HEAD', '/api/pages'],
    ['GET', '/api/pages/'],
    ['GET', '/api/pages/cai-dat'],
    ['DELETE', '/api/pages/cai-dat/meta'],
    ['GET', '/api/pages/cai-dat/meta/'],
    ['GET', '/api/pages/cai-dat/x/meta'],
    ['GET', '/api/pages//meta'],
    ['GET', '/api/deploys'],
    ['GET', '/api/pages/cai-dat/versions/abc'],
    ['POST', '/api/publish/commit/x'],
    ['GET', '/api/unknown'],
  ])('keeps the look-alike %s %s out of reach', async (method, path) => {
    expect(tokenRouteOf(method, path)).toBeUndefined()
    const token = await issueToken(db, [...API_TOKEN_SCOPES])
    expect((await reach(path, { method, token })).status).toBe(403)
  })
})

describe('Authorization header', () => {
  it.each([
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty token', 'Bearer '],
    ['no token', 'Bearer'],
    ['another token format', 'Bearer abc'],
    ['a token without the prefix', `Bearer ${generateApiToken().slice(4)}`],
    ['two tokens', `Bearer ${generateApiToken()} ${generateApiToken()}`],
    ['an unknown token', `Bearer ${generateApiToken()}`],
  ])('with %s is refused even next to a valid session', async (_case, authorization) => {
    const response = await callHub('/api/pages', { jar, headers: { Authorization: authorization } })
    expect(response.status).toBe(401)
    expect(await errorCode(response)).toBe('invalid_token')
  })

  it('works without an Origin and without sign-in settings, which a cookie request needs', async () => {
    const token = await issueToken(db, ['pages:write'])
    const fromElsewhere = { method: 'POST', headers: { Origin: 'https://cli.test' } }
    expect((await reach('/api/publish/commit', { ...fromElsewhere, token })).status).toBe(200)
    expect((await reach('/api/publish/commit', { ...fromElsewhere, jar })).status).toBe(403)

    const unconfigured = createApp(() => ({ ok: false, reason: 'Sign-in is not configured' }))
    expect((await unconfigured.request(hubRequest('/api/pages', { token }), {}, env)).status).toBe(200)
    expect((await unconfigured.request(hubRequest('/api/pages', { jar }), {}, env)).status).toBe(503)
  })

  it('reads the catalog through the Worker with a pages:write token', async () => {
    const response = await callHub('/api/pages', { token: await issueToken(db, ['pages:write']) })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ pages: [] })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.getSetCookie()).toEqual([])
  })
})

describe('last_used_at', () => {
  const lastUsed = async () => (await db.select().from(apiTokens))[0]?.lastUsedAt?.getTime() ?? null
  const use = async (scopes: ApiTokenScope[] = ['pages:write'], path = '/api/pages') =>
    callHub(path, { token: await issueToken(db, scopes) })

  it('is set by the first allowed use and then at most once an hour', async () => {
    const token = await issueToken(db, ['pages:write'])
    expect((await callHub('/api/pages', { token })).status).toBe(200)
    await vi.waitFor(async () => expect(await lastUsed()).toBeGreaterThan(Date.now() - 60_000))

    const recent = Date.now() - LAST_USED_INTERVAL_MS + 60_000
    await db.update(apiTokens).set({ lastUsedAt: new Date(recent) })
    await callHub('/api/pages', { token })
    const old = Date.now() - LAST_USED_INTERVAL_MS - 60_000
    expect(await lastUsed()).toBe(recent)
    await db.update(apiTokens).set({ lastUsedAt: new Date(old) })
    await callHub('/api/pages', { token })
    await vi.waitFor(async () => expect(await lastUsed()).toBeGreaterThan(recent))
  })

  it('is not set by a refused request', async () => {
    expect((await use(['backup:read'])).status).toBe(403)
    expect(await lastUsed()).toBeNull()
  })
})
