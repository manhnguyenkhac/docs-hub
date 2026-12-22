import { env } from 'cloudflare:workers'
import { createDb, pageAccess, pages, session, user } from '@docs-hub/db'
import { verifyGrant } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthState } from '../auth/index.ts'
import { createApp } from '../index.ts'
import { CookieJar, completeSignIn, redirectOf, TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { createFakeGitHubOAuth } from '../test/fake-github-oauth.ts'
import { callHub, hubRequest, seedPage, signInOwner, worker } from '../test/hub-client.ts'

const db = createDb(env.DB)
const GRANT_SECRET = (env as unknown as Record<string, string>).GRANT_SECRET as string

beforeEach(async () => {
  await db.batch([db.delete(user), db.delete(pages), db.delete(pageAccess)])
  await seedPage(db, 'cai-dat')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const locationOf = (response: Response) => response.headers.get('Location') ?? ''

function expectPrivateHeaders(response: Response): void {
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
}

describe('GET /go/:slug as the owner', () => {
  it('redirects to the page with a grant for that page only', async () => {
    const jar = await signInOwner()
    const response = await callHub('/go/cai-dat?to=/b%C3%A0i/1.html', { jar })

    expect(response.status).toBe(302)
    expectPrivateHeaders(response)
    const target = new URL(locationOf(response))
    expect(target.origin).toBe('https://cai-dat.pages.test')
    expect(target.pathname).toBe('/__hub/grant')
    expect([...target.searchParams.keys()]).toEqual(['t', 'to'])
    expect(target.searchParams.get('to')).toBe('/b%C3%A0i/1.html')
    const grant = target.searchParams.get('t') ?? ''
    const verified = await verifyGrant(GRANT_SECRET, grant, 'cai-dat', Date.now())
    expect(verified?.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000)
    expect(await verifyGrant(GRANT_SECRET, grant, 'so-tay', Date.now())).toBeNull()
  })

  it('opens the entry file when no other path was asked for', async () => {
    const jar = await signInOwner()
    await seedPage(db, 'ung-dung', { entry: 'app/main.html' })
    const to = async (path: string) => new URL(locationOf(await callHub(path, { jar }))).searchParams.get('to')
    expect(await to('/go/cai-dat')).toBe('/')
    expect(await to('/go/ung-dung')).toBe('/app/main.html')
    expect(await to('/go/ung-dung?to=/khac.html')).toBe('/khac.html')
  })

  it('only ever lands on the host of the page, whatever another site puts in the link', async () => {
    const jar = await signInOwner()
    for (const to of [
      'https://evil.test/',
      '//evil.test',
      '/\\evil.test',
      '/..//evil.test',
      '/__hub/login',
      '/a?k=token',
      'javascript:alert(1)',
    ]) {
      const response = await callHub(`/go/cai-dat?${new URLSearchParams({ to })}&t=forged&host=evil.test`, {
        jar,
        headers: { 'Sec-Fetch-Site': 'cross-site', Referer: 'https://evil.test/' },
      })
      const target = new URL(locationOf(response))
      expect(target.origin + target.pathname).toBe('https://cai-dat.pages.test/__hub/grant')
      expect(target.searchParams.getAll('t')).toHaveLength(1)
      expect(target.searchParams.get('t')).not.toBe('forged')
      expect(['/', '/a']).toContain(target.searchParams.get('to'))
    }
  })

  it('never reuses a grant', async () => {
    const jar = await signInOwner()
    const grants = new Set<string>()
    for (let i = 0; i < 3; i++) grants.add(locationOf(await callHub('/go/cai-dat', { jar })))
    expect(grants.size).toBe(3)
  })

  it.each(['/go/khong-co', '/go/Cai_Dat', '/go/api', '/go/', '/go/cai-dat/x', '/go/cai-dat.evil.test'])(
    'answers %s with a Vietnamese 404 page and no grant',
    async (path) => {
      const response = await callHub(path, { jar: await signInOwner() })
      expect(response.status).toBe(404)
      expect(response.headers.get('Content-Type')).toBe('text/html; charset=UTF-8')
      expect(response.headers.get('Location')).toBeNull()
      expectPrivateHeaders(response)
      expect(await response.text()).toContain('<h1>Không tìm thấy trang</h1>')
    },
  )

  it('tells that a page was taken down instead of giving a grant', async () => {
    await db.insert(pageAccess).values({ slug: 'cai-dat', visibility: 'gone' })
    const response = await callHub('/go/cai-dat', { jar: await signInOwner() })
    expect(response.status).toBe(410)
    expect(response.headers.get('Location')).toBeNull()
    expect(await response.text()).toContain('<h1>Trang đã được gỡ</h1>')
  })

  it('refuses other methods', async () => {
    const jar = await signInOwner()
    expect((await callHub('/go/cai-dat', { method: 'POST', jar })).status).toBe(404)
  })

  it('forwards a refreshed session cookie with the redirect', async () => {
    const jar = await signInOwner()
    await db.update(session).set({ expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000) })
    const response = await callHub('/go/cai-dat', { jar })
    expect(response.status).toBe(302)
    expect(response.headers.getSetCookie().some((line) => line.includes('session_token='))).toBe(true)
  })
})

describe('GET /go/:slug for anyone else', () => {
  it.each([
    ['/go/cai-dat', '/go/cai-dat'],
    ['/go/cai-dat?to=/a%20b.html', '/go/cai-dat?to=%2Fa%2520b.html'],
    ['/go/cai-dat?to=//evil.test', '/go/cai-dat'],
    // The same answer for a page that does not exist: a visitor cannot list the catalog.
    ['/go/khong-co', '/go/khong-co'],
  ])('sends a signed-out visitor of %s to the login, never with a grant', async (path, next) => {
    const response = await callHub(path)
    expect(response.status).toBe(302)
    expectPrivateHeaders(response)
    const target = new URL(locationOf(response), TEST_HUB_ORIGIN)
    expect(locationOf(response).startsWith('/login?')).toBe(true)
    expect(Object.fromEntries(target.searchParams)).toEqual({ next })
  })

  it('refuses an expired session, a session of someone else and an API token', async () => {
    const jar = await signInOwner()
    await db.update(user).set({ email: 'github-2002@docs-hub.invalid' })
    expect(locationOf(await callHub('/go/cai-dat', { jar }))).toMatch(/^\/login\?/)
    await db.update(user).set({ email: 'github-1001@docs-hub.invalid' })
    expect(locationOf(await callHub('/go/cai-dat', { jar }))).toMatch(/^https:/)
    await db.update(session).set({ expiresAt: new Date(Date.now() - 1000) })
    expect(locationOf(await callHub('/go/cai-dat', { jar }))).toMatch(/^\/login\?/)
    expect(locationOf(await callHub('/go/cai-dat', { token: 'dhp_x' }))).toMatch(/^\/login\?/)
  })
})

describe('missing settings', () => {
  it('answers 503 without a grant and names the variable in the log only', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const jar = await signInOwner()
    const bindings = { ...env, GRANT_SECRET: 'too-short' }
    const response = await createApp(() => getAuthState(env)).request(hubRequest('/go/cai-dat', { jar }), {}, bindings)
    expect(response.status).toBe(503)
    expect(response.headers.get('Location')).toBeNull()
    const text = await response.text()
    expect(text).toContain('<h1>Chưa mở được trang</h1>')
    expect(text).not.toContain('GRANT_SECRET')
    expect(errors.mock.calls).toEqual([['The gate is not configured: GRANT_SECRET']])
  })

  it('answers 503 when sign-in is not configured', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = createApp(() => ({ ok: false, reason: 'Sign-in is not configured: BETTER_AUTH_SECRET' }))
    const response = await app.request(hubRequest('/go/cai-dat'), {}, env)
    expect(response.status).toBe(503)
    expectPrivateHeaders(response)
    expect(errors).toHaveBeenCalledWith('Sign-in is not configured: BETTER_AUTH_SECRET')
  })
})

describe('sign-in that returns to /go', () => {
  const start = (callbackURL: string, jar: CookieJar) =>
    worker(
      hubRequest('/api/auth/sign-in/social', {
        method: 'POST',
        jar,
        // Its own address, so the per-IP sign-in limit of the isolate never trips.
        headers: { 'cf-connecting-ip': `2001:db8:ffff:${Math.floor(Math.random() * 0xffff).toString(16)}::1` },
        body: {
          provider: 'github',
          callbackURL,
          errorCallbackURL: `/login?${new URLSearchParams({ next: callbackURL })}`,
        },
      }),
    )

  it('lands on the page the visitor came for, or back on the login with it', async () => {
    const github = createFakeGitHubOAuth({ clientId: 'Iv-test-client', clientSecret: 'test-client-secret' })
    vi.stubGlobal('fetch', github.fetch)
    const next = '/go/cai-dat?to=%2Fa%2520b.html'
    const signInWith = async (id: number) => {
      const jar = new CookieJar()
      const response = await start(next, jar)
      expect(response.status).toBe(200)
      jar.store(response)
      const { url } = (await response.clone().json()) as { url: string }
      const pending = { start: response, authorizeURL: new URL(url), jar, ip: '2001:db8::1' }
      return completeSignIn(worker, pending, github.issueCode({ id, login: 'ai-do' }))
    }

    const refused = redirectOf(await signInWith(2002))
    expect(refused.origin + refused.pathname).toBe(`${TEST_HUB_ORIGIN}/login`)
    expect(refused.searchParams.get('next')).toBe(next)
    expect(refused.searchParams.get('error')).toBe('not_owner')

    const signedIn = redirectOf(await signInWith(1001))
    expect(signedIn.href).toBe(`${TEST_HUB_ORIGIN}${next}`)
  })

  it('cannot be pointed at another site', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const url of ['https://evil.test/go/cai-dat', '//evil.test/go/cai-dat', '/\\evil.test', '/%2Fevil.test']) {
      expect((await start(url, new CookieJar())).status).toBe(403)
    }
  })
})
