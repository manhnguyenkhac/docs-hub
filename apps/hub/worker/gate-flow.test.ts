import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { accessLog, createDb, pageAccess, pages, rateLimits, shareLinks, usedGrants, user } from '@docs-hub/db'
import type { AccessLogResponse, PageAccess, PasswordCreated, ShareLinkCreated } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGate } from '../../gate/src/server/gate.ts'
import { CookieJar } from './test/auth-flow.ts'
import { callHub, seedPage, signInOwner } from './test/hub-client.ts'

// The hub and the gate together (T3.3–T3.5, T4.6): what one issues or records, the other has to honour. Both run here
// for real on one database, as in production; only the page's files are a stand-in. Their own tests cover each side.

const SLUG = 'cai-dat'
const PAGE = `https://${SLUG}.pages.test`
const CONTENT = 'Nội dung riêng tư'
const HUB_ENV = env as unknown as Record<string, string>
const db = createDb(env.DB)

const files = async (input: RequestInfo | URL) => {
  const { pathname } = new URL(input instanceof Request ? input.url : input)
  if (pathname === '/__hub/page.json') return Response.json({ slug: SLUG, commit: '0'.repeat(40) })
  return new Response(`<h1>${CONTENT}</h1>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

const GATE_ENV = {
  DB: env.DB,
  ASSETS: { fetch: files },
  GRANT_SECRET: HUB_ENV.GRANT_SECRET,
  PASSWORD_PEPPER: HUB_ENV.PASSWORD_PEPPER,
  COOKIE_SECRET: 'test-only-cookie-secret-0123456789abcdef',
  HUB_URL: HUB_ENV.BETTER_AUTH_URL,
}

/** A browser on the page: follows nothing by itself, keeps the page's cookies. Every call meets a fresh isolate. */
async function visit(url: string, jar: CookieJar, form?: Record<string, string>): Promise<Response> {
  const headers = new Headers({ 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Cookie: jar.header() })
  if (form) {
    headers.set('Origin', PAGE)
    headers.set('Sec-Fetch-Site', 'same-origin')
  }
  const request = new Request(new URL(url, PAGE), {
    method: form ? 'POST' : 'GET',
    headers,
    redirect: 'manual',
    ...(form ? { body: new URLSearchParams(form) } : {}),
  })
  const execution = createExecutionContext()
  const context = {
    request,
    env: GATE_ENV,
    next: (forwarded?: Request) => files(forwarded ?? request),
    waitUntil: (work: Promise<unknown>) => execution.waitUntil(work),
  }
  const response = await createGate()(context as unknown as Parameters<ReturnType<typeof createGate>>[0])
  await waitOnExecutionContext(execution)
  jar.store(response)
  return response
}

const locationOf = (response: Response) => response.headers.get('Location') ?? ''

/** Follows hub → grant → page the way a browser does and returns the last answer. */
async function openFromHub(hubJar: CookieJar, pageJar: CookieJar): Promise<Response> {
  const grant = locationOf(await callHub(`/go/${SLUG}`, { jar: hubJar }))
  const accepted = await visit(grant, pageJar)
  expect(accepted.status).toBe(302)
  return visit(locationOf(accepted), pageJar)
}

async function change<T>(hubJar: CookieJar, method: string, path: string, body?: unknown): Promise<T> {
  const response = await callHub(`/api/pages/${SLUG}${path}`, { method, jar: hubJar, body })
  expect(response.status).toBe(200)
  return response.json<T>()
}

let owner: CookieJar

beforeEach(async () => {
  await db.batch([
    db.delete(user),
    db.delete(pages),
    db.delete(pageAccess),
    db.delete(shareLinks),
    db.delete(usedGrants),
    db.delete(rateLimits),
    db.delete(accessLog),
  ])
  await seedPage(db, SLUG)
  owner = await signInOwner()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the owner and a private page', () => {
  it('goes from the page to the hub and back, and reads the page', async () => {
    const pageJar = new CookieJar()
    const refused = await visit('/bai/1.html', pageJar)
    expect(refused.status).toBe(302)
    const go = new URL(locationOf(refused))
    expect(go.origin).toBe(HUB_ENV.BETTER_AUTH_URL)

    const grant = new URL(locationOf(await callHub(go.pathname + go.search, { jar: owner })))
    expect(grant.origin).toBe(PAGE)
    const accepted = await visit(grant.href, pageJar)
    expect(new URL(locationOf(accepted), PAGE).href).toBe(`${PAGE}/bai/1.html`)
    expect(await (await visit('/bai/1.html', pageJar)).text()).toContain(CONTENT)
  })

  it('cannot use a grant twice, nor after 60 seconds', async () => {
    const used = locationOf(await callHub(`/go/${SLUG}`, { jar: owner }))
    expect((await visit(used, new CookieJar())).status).toBe(302)
    const thief = new CookieJar()
    expect((await visit(used, thief)).status).toBe(403)
    expect(thief.values.size).toBe(0)

    const late = locationOf(await callHub(`/go/${SLUG}`, { jar: owner }))
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    expect((await visit(late, thief)).status).toBe(403)
    expect(thief.values.size).toBe(0)
  })

  it('gets no grant without the hub session: the hub asks to sign in', async () => {
    const answer = await callHub(`/go/${SLUG}`, {})
    expect(locationOf(answer)).toContain('/login?next=')
  })
})

describe('a password set in the hub', () => {
  const enter = (password: string, jar: CookieJar) => visit('/__hub/login', jar, { password, to: '/' })

  it('shows in the log as the form, a wrong password and the visit that follows', async () => {
    const { password } = await change<PasswordCreated>(owner, 'POST', '/access/password', {})
    const reader = new CookieJar()
    await visit('/bai/1.html?k=bi-mat', reader)
    await enter('sai-mat-khau-1', reader)
    await enter(password, reader)
    await visit('/', reader)
    const log = await callHub(`/api/access-log?slug=${SLUG}`, { jar: owner })
    const { entries } = await log.json<AccessLogResponse>()
    expect(entries.map(({ kind, path }) => `${kind} ${path}`)).toEqual([
      'password /',
      'denied /__hub/login',
      'denied /bai/1.html',
    ])
  })

  it('opens the page until it changes; then the old password and the old cookie are refused', async () => {
    const { password } = await change<PasswordCreated>(owner, 'POST', '/access/password', {})
    const reader = new CookieJar()
    expect(await (await visit('/', reader)).text()).not.toContain(CONTENT)
    expect((await enter('sai-mat-khau-1', reader)).status).toBe(401)
    expect((await visit('/', reader)).status).toBe(401)
    expect((await enter(password, reader)).status).toBe(303)
    expect(await (await visit('/', reader)).text()).toContain(CONTENT)

    const next = await change<PasswordCreated>(owner, 'POST', '/access/password', {})
    expect((await visit('/', reader)).status).toBe(401)
    await enter(password, reader)
    expect((await visit('/', reader)).status).toBe(401)
    await enter(next.password, reader)
    expect((await visit('/', reader)).status).toBe(200)
  })

  it('is refused at the sixth try within 15 minutes, right or wrong', async () => {
    const { password } = await change<PasswordCreated>(owner, 'POST', '/access/password', {})
    const reader = new CookieJar()
    for (let attempt = 0; attempt < 5; attempt++) await enter(`sai-mat-khau-${attempt}`, reader)
    expect((await enter(password, reader)).status).toBe(429)
    expect((await visit('/', reader)).status).toBe(401)
  })
})

describe('a share link made in the hub', () => {
  it('opens the page until it is revoked or runs out', async () => {
    await change<PageAccess>(owner, 'PUT', '/access', { visibility: 'link' })
    const first = await change<ShareLinkCreated>(owner, 'POST', '/links', { label: 'Khách A', days: 1 })
    const guest = new CookieJar()
    const opened = await visit(first.url, guest)
    expect(opened.status).toBe(302)
    expect(locationOf(opened)).not.toContain('k=')
    expect((await visit('/', guest)).status).toBe(200)

    const other = await change<ShareLinkCreated>(owner, 'POST', '/links', { label: 'Khách B', days: 1 })
    await change<PageAccess>(owner, 'DELETE', `/links/${first.link.id}`)
    expect((await visit('/', guest)).status).toBe(403)
    expect((await visit(first.url, new CookieJar())).status).toBe(403)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 24 * 60 * 60 * 1000 + 1000 })
    expect((await visit(other.url, new CookieJar())).status).toBe(403)
  })
})

describe('what ends every access at once', () => {
  it('a take-down answers 410 to everyone, the owner included; after put-back the owner comes in again', async () => {
    const reader = new CookieJar()
    expect((await openFromHub(owner, reader)).status).toBe(200)
    await change<PageAccess>(owner, 'POST', '/take-down')
    expect((await visit('/', reader)).status).toBe(410)
    expect((await visit('https://a1b2c3d4.pages.test/', reader)).status).toBe(410)
    expect((await callHub(`/go/${SLUG}`, { jar: owner })).status).toBe(410)

    await change<PageAccess>(owner, 'POST', '/put-back')
    expect((await visit('/', reader)).status).toBe(302)
    expect((await openFromHub(owner, new CookieJar())).status).toBe(200)
  })

  it('signing out the other devices ends the page cookies that were made before', async () => {
    const lostPhone = new CookieJar()
    expect((await openFromHub(owner, lostPhone)).status).toBe(200)
    expect((await callHub('/api/devices/sign-out', { method: 'POST', jar: owner })).status).toBe(200)
    expect((await visit('/', lostPhone)).status).toBe(302)
    // A grant signed in the second of the sign-out is refused as well (next test).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1000 })
    expect((await openFromHub(owner, new CookieJar())).status).toBe(200)
  })

  it('signing out the other devices ends the grants they fetched before; one fetched a second later works', async () => {
    const lostPhone = await signInOwner()
    vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / 1000) * 1000 + 100 })
    const stolen = locationOf(await callHub(`/go/${SLUG}`, { jar: lostPhone }))
    expect((await callHub('/api/devices/sign-out', { method: 'POST', jar: owner })).status).toBe(200)
    const thief = new CookieJar()
    expect((await visit(stolen, thief)).status).toBe(403)
    expect(thief.values.size).toBe(0)
    vi.setSystemTime(Date.now() + 1000)
    expect((await openFromHub(owner, new CookieJar())).status).toBe(200)
  })
})
