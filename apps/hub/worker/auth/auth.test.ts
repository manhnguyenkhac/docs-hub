import { env } from 'cloudflare:workers'
import { account, createDb, session, user, verification } from '@docs-hub/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginSignIn,
  CookieJar,
  completeSignIn,
  redirectOf,
  signIn,
  startSignIn,
  TEST_HUB_ORIGIN,
} from '../test/auth-flow.ts'
import { createFakeGitHubOAuth, type FakeGitHubOAuth } from '../test/fake-github-oauth.ts'
import { type Auth, createAuth } from './auth.ts'
import type { AuthConfig } from './config.ts'

const db = createDb(env.DB)
const config: AuthConfig = {
  secret: 'test-only-secret-0123456789-abcdefghijklmnop',
  baseURL: TEST_HUB_ORIGIN,
  githubClientId: 'Iv-test-client',
  githubClientSecret: 'test-client-secret',
  ownerGitHubId: '1001',
}
const owner = { id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu', avatar_url: 'https://avatars.test/u/1001' }
const stranger = { id: 2002, login: 'nguoi-la', name: 'Người lạ' }

let github: FakeGitHubOAuth
let auth: Auth

beforeEach(async () => {
  // D1 is shared by the tests of a file; deleting users cascades to their sessions and accounts.
  await db.delete(user)
  await db.delete(verification)
  github = createFakeGitHubOAuth({ clientId: config.githubClientId, clientSecret: config.githubClientSecret })
  vi.stubGlobal('fetch', github.fetch)
  auth = createAuth({ db, config, rateLimit: false })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const handler = (request: Request) => auth.handler(request)

function postSignIn(body: Record<string, unknown>): Promise<Response> {
  return handler(
    new Request(`${TEST_HUB_ORIGIN}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: TEST_HUB_ORIGIN, 'cf-connecting-ip': '2001:db8::1' },
      body: JSON.stringify({ provider: 'github', callbackURL: '/', errorCallbackURL: '/login', ...body }),
    }),
  )
}

/** A D1 binding whose every query fails, as when D1 is unavailable or out of quota. */
function failingD1(): D1Database {
  const fail = () => Promise.reject(new Error('D1_ERROR: database unavailable'))
  const statement = { bind: () => statement, all: fail, raw: fail, first: fail, run: fail }
  return { prepare: () => statement, batch: fail, exec: fail } as unknown as D1Database
}

async function rows() {
  return {
    users: await db.select().from(user),
    accounts: await db.select().from(account),
    sessions: await db.select().from(session),
  }
}

function sessionCookieOf(jar: CookieJar): string | undefined {
  return [...jar.values.keys()].find((name) => name.endsWith('session_token'))
}

describe('GitHub sign-in', () => {
  it('starts at GitHub with PKCE, state and no OAuth scopes', async () => {
    const response = await startSignIn(handler, new CookieJar())
    expect(response.status).toBe(200)
    const url = new URL(((await response.json()) as { url: string }).url)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/login/oauth/authorize')
    expect(url.searchParams.get('client_id')).toBe(config.githubClientId)
    expect(url.searchParams.get('redirect_uri')).toBe(`${TEST_HUB_ORIGIN}/api/auth/callback/github`)
    expect(url.searchParams.get('state')).toBeTruthy()
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('scope') ?? '').toBe('')
    expect(github.requests).toHaveLength(0)
  })

  it('keeps the OAuth state in an encrypted short-lived cookie, not in D1', async () => {
    const response = await startSignIn(handler, new CookieJar())
    const state = new URL(((await response.json()) as { url: string }).url).searchParams.get('state') ?? ''
    const cookie = response.headers.getSetCookie().find((line) => line.startsWith('__Secure-better-auth.oauth_state='))
    expect(cookie).toMatch(/;\s*HttpOnly/i)
    expect(cookie).toMatch(/;\s*Secure/i)
    expect(cookie).toMatch(/;\s*SameSite=Lax/i)
    expect(cookie).toMatch(/;\s*Max-Age=600/i)
    expect(cookie).not.toContain(state)
    expect(await db.select().from(verification)).toHaveLength(0)
  })

  // The state cookie cannot tell that it was used; a replayed callback fails because GitHub
  // accepts each code once. These tests pin that the hub then ends at /login without a session.
  it('ends at /login without a session when GitHub refuses the code', async () => {
    const { callback, jar } = await signIn(handler, 'never-issued')
    expect(redirectOf(callback).pathname).toBe('/login')
    expect(redirectOf(callback).searchParams.get('error')).toBeTruthy()
    expect(sessionCookieOf(jar)).toBeUndefined()
    expect(github.requests.map((r) => r.url)).toStrictEqual(['https://github.com/login/oauth/access_token'])
    expect(await rows()).toStrictEqual({ users: [], accounts: [], sessions: [] })
  })

  it('creates no second session when a callback is replayed with a copy of the state cookie', async () => {
    const pending = await beginSignIn(handler)
    const copied = new CookieJar()
    for (const [name, value] of pending.jar.values) copied.values.set(name, value)
    const code = github.issueCode(owner)
    expect(redirectOf(await completeSignIn(handler, pending, code)).pathname).toBe('/')

    const replay = await completeSignIn(handler, { ...pending, jar: copied }, code)
    expect(redirectOf(replay).pathname).toBe('/login')
    expect(sessionCookieOf(copied)).toBeUndefined()
    expect((await rows()).sessions).toHaveLength(1)
  })

  it('gives the owner a session and stores one user, account and session', async () => {
    const { callback, jar } = await signIn(handler, github.issueCode(owner))
    expect(callback.status).toBe(302)
    expect(redirectOf(callback).pathname).toBe('/')
    expect(redirectOf(callback).search).toBe('')

    const cookieName = sessionCookieOf(jar)
    expect(cookieName).toBe('__Secure-better-auth.session_token')
    const setCookie = callback.headers.getSetCookie().find((line) => line.startsWith(`${cookieName}=`)) ?? ''
    expect(setCookie).toMatch(/;\s*HttpOnly/i)
    expect(setCookie).toMatch(/;\s*Secure/i)
    expect(setCookie).toMatch(/;\s*SameSite=Lax/i)
    expect(setCookie).toMatch(/;\s*Path=\//i)

    const { users, accounts, sessions } = await rows()
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      name: 'Chủ sở hữu',
      email: 'github-1001@docs-hub.invalid',
      image: 'https://avatars.test/u/1001',
    })
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ providerId: 'github', accountId: '1001', userId: users[0]?.id })
    expect(sessions).toHaveLength(1)

    const found = await auth.api.getSession({ headers: new Headers({ Cookie: jar.header() }) })
    expect(found?.user.email).toBe('github-1001@docs-hub.invalid')
  })

  it('calls GitHub exactly twice: the token exchange with PKCE, then GET /user', async () => {
    await signIn(handler, github.issueCode(owner))
    expect(github.requests.map((r) => `${r.method} ${r.url}`)).toStrictEqual([
      'POST https://github.com/login/oauth/access_token',
      'GET https://api.github.com/user',
    ])
    const exchange = github.requests[0]?.body
    expect(exchange?.get('redirect_uri')).toBe(`${TEST_HUB_ORIGIN}/api/auth/callback/github`)
    expect(exchange?.get('code_verifier')).toBeTruthy()
  })

  it('never stores the OAuth tokens, on the first or a later sign-in', async () => {
    await signIn(handler, github.issueCode(owner))
    const second = await signIn(handler, github.issueCode(owner))
    expect(redirectOf(second.callback).pathname).toBe('/')

    const { users, accounts, sessions } = await rows()
    expect(users).toHaveLength(1)
    expect(accounts).toHaveLength(1)
    expect(sessions).toHaveLength(2)
    expect(accounts[0]).toMatchObject({ accessToken: null, refreshToken: null, idToken: null })

    const stored = JSON.stringify({ users, accounts, sessions, verification: await db.select().from(verification) })
    expect(github.issuedTokens).toHaveLength(4)
    for (const token of github.issuedTokens) expect(stored).not.toContain(token)
    expect(stored).not.toMatch(/gh[or]_fake/)
    expect(stored).not.toContain('@example.test')
  })

  it('refuses another GitHub user without writing a user, account or session', async () => {
    const { callback, jar } = await signIn(handler, github.issueCode(stranger))
    expect(callback.status).toBe(302)
    const target = redirectOf(callback)
    expect(target.pathname).toBe('/login')
    expect(target.searchParams.get('error')).toBe('not_owner')
    expect(sessionCookieOf(jar)).toBeUndefined()
    expect(await rows()).toStrictEqual({ users: [], accounts: [], sessions: [] })
  })

  it('refuses another GitHub user after the owner has signed in', async () => {
    await signIn(handler, github.issueCode(owner))
    const { callback, jar } = await signIn(handler, github.issueCode({ ...stranger, login: owner.login }))
    expect(redirectOf(callback).searchParams.get('error')).toBe('not_owner')
    expect(sessionCookieOf(jar)).toBeUndefined()
    const { users, accounts, sessions } = await rows()
    expect([users.length, accounts.length, sessions.length]).toStrictEqual([1, 1, 1])
  })

  it('refuses the owner when OWNER_GITHUB_ID changes, even with an existing account', async () => {
    await signIn(handler, github.issueCode(owner))
    auth = createAuth({ db, config: { ...config, ownerGitHubId: '3003' }, rateLimit: false })
    const { callback, jar } = await signIn(handler, github.issueCode(owner))
    expect(redirectOf(callback).searchParams.get('error')).toBe('not_owner')
    expect(sessionCookieOf(jar)).toBeUndefined()
    expect((await rows()).sessions).toHaveLength(1)
  })

  it('refuses a callback whose state was changed', async () => {
    const { callback, jar } = await signIn(handler, github.issueCode(owner), { state: (s) => `${s}x` })
    expect(callback.status).toBe(302)
    expect(redirectOf(callback).pathname).toBe('/login')
    expect(redirectOf(callback).searchParams.get('error')).toBeTruthy()
    expect(sessionCookieOf(jar)).toBeUndefined()
    expect((await rows()).sessions).toHaveLength(0)
  })

  it('refuses a callback without the state cookie of the browser that started it', async () => {
    const start = await startSignIn(handler, new CookieJar())
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state') ?? ''
    const callbackURL = `${TEST_HUB_ORIGIN}/api/auth/callback/github?code=${github.issueCode(owner)}&state=${state}`
    const callback = await handler(new Request(callbackURL, { redirect: 'manual' }))
    expect(redirectOf(callback).pathname).toBe('/login')
    expect(callback.headers.getSetCookie().some((line) => /session_token=[^;]/.test(line))).toBe(false)
  })

  it('refuses to start a sign-in from another origin', async () => {
    const response = await startSignIn(handler, new CookieJar(), '2001:db8::1', 'https://evil.test')
    expect(response.status).toBe(403)
    expect(await db.select().from(verification)).toHaveLength(0)
  })

  it('refuses an ID-token sign-in, even with a valid GitHub token of the owner', async () => {
    const response = await postSignIn({ idToken: { token: 'x', accessToken: github.issueAccessToken(owner) } })
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(response.headers.getSetCookie().some((line) => /session_token=[^;]/.test(line))).toBe(false)
    expect(github.requests).toHaveLength(0)
    expect(await rows()).toStrictEqual({ users: [], accounts: [], sessions: [] })
  })

  it.each([
    ['callbackURL', 'https://evil.test/'],
    ['callbackURL', '//evil.test'],
    ['callbackURL', '/\\evil.test'],
    ['errorCallbackURL', 'https://evil.test/login'],
    ['newUserCallbackURL', '//evil.test'],
  ])('refuses to start a sign-in whose %s is %s', async (field, url) => {
    const response = await postSignIn({ [field]: url })
    expect(response.status).toBe(403)
  })

  it('logs a failed session lookup without the query parameters', async () => {
    const { jar } = await signIn(handler, github.issueCode(owner))
    const token = (await rows()).sessions[0]?.token ?? ''
    expect(token).not.toBe('')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = createAuth({ db: createDb(failingD1()), config, rateLimit: false })

    await broken.api.getSession({ headers: new Headers({ Cookie: jar.header() }) }).catch(() => null)
    expect(errors).toHaveBeenCalled()
    const logged = [...errors.mock.calls, ...warnings.mock.calls].flat().map(String).join('\n')
    expect(logged).not.toContain(token)
    expect(logged).not.toContain('2001:db8')
  })

  it('rate-limits sign-in starts per IP (IPv6 per /64) when the limit is on', async () => {
    const limited = createAuth({ db, config, rateLimit: true })
    const start = (ip: string) => startSignIn((r) => limited.handler(r), new CookieJar(), ip)
    const statuses: number[] = []
    for (let i = 0; i < 4; i++) statuses.push((await start(`2001:db8:77::${i + 1}`)).status)
    expect(statuses).toStrictEqual([200, 200, 200, 429])
    expect((await start('2001:db8:78::1')).status).toBe(200)
  })
})
