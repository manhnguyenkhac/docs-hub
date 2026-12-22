import { env } from 'cloudflare:workers'
import {
  createDb,
  eq,
  kvCache,
  type PageVisibility,
  pageAccess,
  pages,
  pageVersions,
  shareLinks,
  user,
} from '@docs-hub/db'
import {
  type PageAccess,
  type PasswordCreated,
  SETTABLE_VISIBILITIES,
  SHARE_TOKEN_PATTERN,
  type ShareLinkCreated,
  sha256Hex,
  verifyPassword,
} from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthState } from '../auth/index.ts'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { createApp } from '../index.ts'
import type { CookieJar } from '../test/auth-flow.ts'
import { createFakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { callHub, errorCode, hubRequest, seedPage, signInOwner } from '../test/hub-client.ts'

const db = createDb(env.DB)
const PEPPER = (env as unknown as Record<string, string>).PASSWORD_PEPPER as string
const DAY_MS = 24 * 60 * 60 * 1000
const FUTURE = new Date(Date.now() + 30 * DAY_MS)
let jar: CookieJar

beforeEach(async () => {
  await db.batch([
    db.delete(user),
    db.delete(pages),
    db.delete(pageAccess),
    db.delete(pageVersions),
    db.delete(shareLinks),
    db.delete(kvCache),
  ])
  jar = await signInOwner()
  await seedPage(db, 'cai-dat')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const call = (method: string, path: string, body?: unknown) => callHub(`/api/pages${path}`, { method, jar, body })

async function ok<T>(response: Promise<Response>): Promise<T> {
  const answer = await response
  expect(answer.status).toBe(200)
  return (await answer.json()) as T
}

async function expectError(response: Promise<Response>, status: number, code: string): Promise<void> {
  const answer = await response
  expect(answer.status).toBe(status)
  expect(await errorCode(answer)).toBe(code)
}

const ruleOf = async (slug: string) => (await db.select().from(pageAccess).where(eq(pageAccess.slug, slug)))[0]
const setLevel = (visibility: PageVisibility, fields: Partial<typeof pageAccess.$inferInsert> = {}) =>
  db
    .insert(pageAccess)
    .values({ slug: 'cai-dat', visibility, ...fields })
    .onConflictDoUpdate({ target: pageAccess.slug, set: { visibility, ...fields } })
const addLink = async (fields: Partial<typeof shareLinks.$inferInsert> = {}) => {
  const values = { slug: 'cai-dat', tokenHash: crypto.randomUUID(), expiresAt: FUTURE, ...fields }
  const [row] = await db.insert(shareLinks).values(values).returning({ id: shareLinks.id })
  return row?.id as number
}

const WRITES: [method: string, path: string, body?: unknown][] = [
  ['PUT', '/cai-dat/access', { visibility: 'public' }],
  ['POST', '/cai-dat/access/password', {}],
  ['POST', '/cai-dat/links', { days: 7 }],
  ['DELETE', '/cai-dat/links/1'],
  ['POST', '/cai-dat/take-down'],
  ['POST', '/cai-dat/put-back'],
]

describe('every access endpoint', () => {
  it('needs the owner session and, to change anything, the hub origin', async () => {
    expect((await callHub('/api/pages/cai-dat/access')).status).toBe(401)
    for (const [method, path, body] of WRITES) {
      expect((await callHub(`/api/pages${path}`, { method, body })).status).toBe(401)
      const headers = { Origin: 'https://cai-dat.pages.test' }
      expect((await callHub(`/api/pages${path}`, { method, body, jar, headers })).status).toBe(403)
    }
    expect(await ruleOf('cai-dat')).toBeUndefined()
  })

  it('answers 404 and writes nothing for a page that is not in the catalog', async () => {
    // A removed page keeps its access row: opening it would hand its access to the next page with this slug (D-41).
    await db.insert(pageAccess).values({ slug: 'da-xoa', visibility: 'private', passwordHash: 'h', credVersion: 4 })
    await db.insert(shareLinks).values({ slug: 'da-xoa', tokenHash: 'old', expiresAt: FUTURE, revokedAt: new Date(1) })
    const before = [await ruleOf('da-xoa'), await db.select().from(shareLinks)]
    for (const slug of ['da-xoa', 'khong-co', 'Sai_Slug']) {
      await expectError(call('GET', `/${slug}/access`), 404, 'page_not_found')
      for (const [method, path, body] of WRITES) {
        await expectError(call(method, path.replace('cai-dat', slug), body), 404, 'page_not_found')
      }
      await expectError(call('PUT', `/${slug}/access`, { visibility: 'password' }), 404, 'page_not_found')
    }
    expect([await ruleOf('da-xoa'), await db.select().from(shareLinks)]).toEqual(before)
    expect(await db.select().from(pageAccess)).toHaveLength(1)
  })

  it('refuses a wrong body with 400 and changes nothing', async () => {
    const wrong: [method: string, path: string, body?: unknown][] = [
      ['PUT', '/cai-dat/access', { visibility: 'gone' }],
      ['PUT', '/cai-dat/access', { visibility: 'open' }],
      ['PUT', '/cai-dat/access', { visibility: 'public', extra: 1 }],
      ['PUT', '/cai-dat/access'],
      ['PUT', '/cai-dat/access', '{"visibility":'],
      ['PUT', '/cai-dat/access', `{"visibility":"public"${' '.repeat(20_000)}}`],
      ['POST', '/cai-dat/access/password', { password: 'ngan-qua' }],
      ['POST', '/cai-dat/access/password', { password: `  ${'a'.repeat(11)}  ` }],
      ['POST', '/cai-dat/access/password', { password: 'a'.repeat(201) }],
      ['POST', '/cai-dat/access/password', 'null'],
      ['POST', '/cai-dat/links', {}],
      ['POST', '/cai-dat/links', { days: 0 }],
      ['POST', '/cai-dat/links', { days: 366 }],
      ['POST', '/cai-dat/links', { days: 1.5 }],
      ['POST', '/cai-dat/links', { days: 7, label: 'x'.repeat(101) }],
    ]
    await setLevel('link')
    const before = await ruleOf('cai-dat')
    for (const [method, path, body] of wrong) await expectError(call(method, path, body), 400, 'bad_request')
    expect(await ruleOf('cai-dat')).toEqual(before)
    expect(await db.select().from(shareLinks)).toEqual([])
  })

  it('never answers with a hash, a salt or cred_version', async () => {
    await setLevel('link', { passwordHash: 'hash-must-not-leak', passwordSalt: 'salt-must-not-leak', credVersion: 77 })
    const id = await addLink({ tokenHash: 'token-hash-must-not-leak', label: 'Khách' })
    const answers: string[] = []
    let salt: string | null = null
    for (const [method, path, body] of [
      ['GET', '/cai-dat/access'],
      ['POST', '/cai-dat/links', { days: 1 }],
      ['DELETE', `/cai-dat/links/${id}`],
      ['PUT', '/cai-dat/access', { visibility: 'password' }],
      ['POST', '/cai-dat/access/password', {}],
      ['POST', '/cai-dat/take-down'],
      ['POST', '/cai-dat/put-back'],
    ] as [string, string, unknown?][]) {
      const response = await call(method, path, body)
      expect(response.status).toBe(200)
      answers.push(await response.text())
      // The take-down forgets the password again.
      if (path.endsWith('/password')) salt = (await ruleOf('cai-dat'))?.passwordSalt ?? null
    }
    expect(salt).toMatch(/^[\w-]{22}$/)
    for (const text of answers) {
      expect(text).not.toMatch(/must-not-leak|password_?hash|password_?salt|token_?hash|cred_?version|pbkdf2/i)
      expect(text).not.toContain(salt)
    }
  })
})

describe('GET /api/pages/:slug/access', () => {
  it('shows a page without a rule as private', async () => {
    expect(await ok(call('GET', '/cai-dat/access'))).toEqual({
      slug: 'cai-dat',
      visibility: 'private',
      hasPassword: false,
      url: 'https://cai-dat.pages.test/',
      links: [],
    })
    // Reading writes nothing.
    expect(await ruleOf('cai-dat')).toBeUndefined()
  })

  it('lists the links of this page only, newest first, ended ones included', async () => {
    await seedPage(db, 'so-tay')
    await setLevel('link', { passwordHash: 'h', passwordSalt: 's' })
    const at = new Date('2026-12-01T00:00:00Z')
    const first = await addLink({ label: 'Cũ', expiresAt: at, revokedAt: at, lastUsedAt: at, useCount: 3 })
    await addLink({ slug: 'so-tay', label: 'Trang khác' })
    const last = await addLink({ label: 'Mới' })
    expect(await ok(call('GET', '/cai-dat/access'))).toEqual({
      slug: 'cai-dat',
      visibility: 'link',
      hasPassword: true,
      url: 'https://cai-dat.pages.test/',
      links: [
        { id: last, label: 'Mới', expiresAt: FUTURE.toISOString(), revokedAt: null, lastUsedAt: null, useCount: 0 },
        {
          id: first,
          label: 'Cũ',
          expiresAt: at.toISOString(),
          revokedAt: at.toISOString(),
          lastUsedAt: at.toISOString(),
          useCount: 3,
        },
      ],
    })
  })
})

describe('the address of the page', () => {
  it('comes with every answer and names the entry file when that is not index.html', async () => {
    await seedPage(db, 'ghi-chu', { entry: 'ban do.html' })
    const url = 'https://ghi-chu.pages.test/ban%20do.html'
    for (const [method, path, body] of [
      ['GET', '/access'],
      ['PUT', '/access', { visibility: 'public' }],
      ['POST', '/take-down'],
      ['POST', '/put-back'],
    ] as [string, string, unknown?][]) {
      expect(await ok(call(method, `/ghi-chu${path}`, body))).toMatchObject({ slug: 'ghi-chu', url })
    }
    expect(await ok(call('POST', '/ghi-chu/access/password', {}))).toMatchObject({ access: { url } })
  })

  it('is null while the host of the pages is not configured, and the rule still loads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = createApp(() => getAuthState(env))
    const response = await app.request(hubRequest('/api/pages/cai-dat/access', { jar }), {}, { ...env, PAGES_HOST: '' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ visibility: 'private', url: null })
  })
})

describe('PUT /api/pages/:slug/access', () => {
  it('moves between the levels and keeps cred_version', async () => {
    for (const visibility of ['public', 'link', 'private'] as const) {
      expect(await ok(call('PUT', '/cai-dat/access', { visibility }))).toMatchObject({ visibility })
      expect(await ruleOf('cai-dat')).toMatchObject({ visibility, credVersion: 1 })
    }
  })

  it('refuses `password` until a password is set', async () => {
    await expectError(call('PUT', '/cai-dat/access', { visibility: 'password' }), 409, 'password_required')
    expect((await ruleOf('cai-dat'))?.visibility ?? 'private').toBe('private')
    await ok(call('POST', '/cai-dat/access/password', {}))
    await ok(call('PUT', '/cai-dat/access', { visibility: 'private' }))
    expect(await ok(call('PUT', '/cai-dat/access', { visibility: 'password' }))).toMatchObject({
      visibility: 'password',
      hasPassword: true,
    })
  })
})

describe('POST /api/pages/:slug/access/password', () => {
  it('generates a password, stores only its hash and turns the level on', async () => {
    const { password, access } = await ok<PasswordCreated>(call('POST', '/cai-dat/access/password', {}))
    expect(password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)
    expect(access).toMatchObject({ visibility: 'password', hasPassword: true })
    const rule = await ruleOf('cai-dat')
    // No row meant cred_version 1, so cookies made before the first password carry 1 and stop working.
    expect(rule).toMatchObject({ visibility: 'password', credVersion: 2 })
    expect(JSON.stringify(rule)).not.toContain(password)
    const record = { hash: rule?.passwordHash ?? '', salt: rule?.passwordSalt ?? '' }
    expect(await verifyPassword(password, PEPPER, record)).toBe(true)
  })

  it('takes a chosen password and bumps cred_version on every change', async () => {
    await setLevel('public', { credVersion: 5 })
    const chosen = 'mật khẩu của tôi'
    const first = await ok<PasswordCreated>(call('POST', '/cai-dat/access/password', { password: ` ${chosen} ` }))
    expect(first.password).toBe(chosen)
    const before = await ruleOf('cai-dat')
    expect(before).toMatchObject({ visibility: 'password', credVersion: 6 })
    await ok(call('POST', '/cai-dat/access/password', { password: chosen }))
    const after = await ruleOf('cai-dat')
    expect(after?.credVersion).toBe(7)
    expect(after?.passwordSalt).not.toBe(before?.passwordSalt)
  })
})

describe('share links', () => {
  it('are created at level `link`, with the token only in the URL of this answer', async () => {
    await setLevel('link')
    const started = Date.now()
    const { url, link } = await ok<ShareLinkCreated>(call('POST', '/cai-dat/links', { label: ' Khách A ', days: 7 }))
    const target = new URL(url)
    expect(target.origin + target.pathname).toBe('https://cai-dat.pages.test/')
    const token = target.searchParams.get('k') ?? ''
    expect(token).toMatch(SHARE_TOKEN_PATTERN)
    expect(link).toMatchObject({ label: 'Khách A', revokedAt: null, lastUsedAt: null, useCount: 0 })
    const expiresIn = Date.parse(link.expiresAt) - started
    expect(expiresIn).toBeGreaterThanOrEqual(7 * DAY_MS)
    expect(expiresIn).toBeLessThan(7 * DAY_MS + 60_000)

    const rows = await db.select().from(shareLinks)
    expect(rows.map((row) => row.tokenHash)).toEqual([await sha256Hex(token)])
    expect(JSON.stringify(rows)).not.toContain(token)
    expect(await (await call('GET', '/cai-dat/access')).text()).not.toContain(token)
  })

  it('open the entry file of the page', async () => {
    await seedPage(db, 'ung-dung', { entry: 'main.html' })
    await db.insert(pageAccess).values({ slug: 'ung-dung', visibility: 'link' })
    const { url } = await ok<ShareLinkCreated>(call('POST', '/ung-dung/links', { days: 1 }))
    expect(url).toMatch(/^https:\/\/ung-dung\.pages\.test\/main\.html\?k=/)
  })

  it.each(['private', 'password', 'public', 'gone'] as const)('are refused at level `%s`', async (visibility) => {
    await setLevel(visibility, { passwordHash: 'h' })
    await expectError(call('POST', '/cai-dat/links', { days: 7 }), 409, 'visibility_not_link')
    expect(await db.select().from(shareLinks)).toEqual([])
  })

  it('can be revoked one by one, at any level, and stay revoked', async () => {
    await setLevel('private')
    const kept = await addLink()
    const id = await addLink()
    const access = await ok<PageAccess>(call('DELETE', `/cai-dat/links/${id}`))
    const revokedAt = access.links.find((link) => link.id === id)?.revokedAt
    expect(Date.now() - Date.parse(revokedAt ?? '')).toBeLessThan(60_000)
    expect(access.links.find((link) => link.id === kept)?.revokedAt).toBeNull()
    await db
      .update(shareLinks)
      .set({ revokedAt: new Date(1000) })
      .where(eq(shareLinks.id, id))
    const again = await ok<PageAccess>(call('DELETE', `/cai-dat/links/${id}`))
    expect(again.links.find((link) => link.id === id)?.revokedAt).toBe(new Date(1000).toISOString())
  })

  it('of another page cannot be revoked through this one', async () => {
    await seedPage(db, 'so-tay')
    const id = await addLink({ slug: 'so-tay' })
    for (const wrong of [id, id + 100, 0, 'abc', '1e3', '9'.repeat(30)]) {
      await expectError(call('DELETE', `/cai-dat/links/${wrong}`), 404, 'link_not_found')
    }
    expect((await db.select().from(shareLinks))[0]?.revokedAt).toBeNull()
  })
})

describe('take-down and put-back', () => {
  it.each(['private', 'password', 'link', 'public'] as const)('take a `%s` page down for everyone', async (level) => {
    await setLevel(level, { passwordHash: 'h', passwordSalt: 's', credVersion: 3 })
    const old = await addLink({ revokedAt: new Date(1000) })
    await addLink()
    const access = await ok<PageAccess>(call('POST', '/cai-dat/take-down'))
    expect(access.visibility).toBe('gone')
    expect(access.hasPassword).toBe(false)
    expect(access.links).toHaveLength(2)
    expect(access.links.every((link) => link.revokedAt !== null)).toBe(true)
    expect(access.links.find((link) => link.id === old)?.revokedAt).toBe(new Date(1000).toISOString())
    const forgotten = { passwordHash: null, passwordSalt: null }
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'gone', credVersion: 4, ...forgotten })

    // Repeating it changes nothing.
    await ok(call('POST', '/cai-dat/take-down'))
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'gone', credVersion: 4 })
  })

  it('leave the links of other pages alone', async () => {
    await seedPage(db, 'so-tay')
    await addLink({ slug: 'so-tay' })
    await ok(call('POST', '/cai-dat/take-down'))
    expect((await db.select().from(shareLinks))[0]?.revokedAt).toBeNull()
    expect(await ruleOf('so-tay')).toBeUndefined()
  })

  it('a page that is gone only comes back through put-back, as private and without its links', async () => {
    // Never had a rule: private with cred_version 1.
    await ok(call('POST', '/cai-dat/take-down'))
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'gone', credVersion: 2 })
    for (const visibility of SETTABLE_VISIBILITIES) {
      await expectError(call('PUT', '/cai-dat/access', { visibility }), 409, 'page_gone')
    }
    await expectError(call('POST', '/cai-dat/access/password', {}), 409, 'page_gone')
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'gone', credVersion: 2, passwordHash: null })

    expect(await ok(call('POST', '/cai-dat/put-back'))).toMatchObject({ visibility: 'private' })
    await expectError(call('POST', '/cai-dat/put-back'), 409, 'not_gone')
  })

  it('put-back refuses a page that was not taken down', async () => {
    await expectError(call('POST', '/cai-dat/put-back'), 409, 'not_gone')
    await setLevel('public')
    await expectError(call('POST', '/cai-dat/put-back'), 409, 'not_gone')
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'public' })
  })
})

describe('a page that is gone and the catalog reconcile', () => {
  it('stays gone through edits and ends as private once its folder is removed', async () => {
    await db.delete(pages)
    const content = createFakeContentRepo()
    const reconcile = () => reconcileCatalog({ db, repo: content.repo })
    await content.push('Hai trang', { 'cai-dat': { meta: pageMeta('A') }, 'so-tay': { meta: pageMeta('B') } })
    await reconcile()
    await ok(call('POST', '/cai-dat/take-down'))

    await content.push('Sửa trang đã gỡ', { 'cai-dat': { meta: pageMeta('A2'), site: 'v2' } })
    await reconcile()
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'gone' })

    // A changed customer resets the access of a page (D-48), but never puts a page back.
    await content.push('Đổi khách hàng', { 'cai-dat': { meta: pageMeta('A2', { customer: 'Khách hàng B' }) } })
    await reconcile()
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'gone', credVersion: 3 })

    await content.push('Xoá trang', { 'cai-dat': null })
    await reconcile()
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'private', credVersion: 4 })
    await expectError(call('POST', '/cai-dat/put-back'), 404, 'page_not_found')
  })
})

describe('missing settings', () => {
  it('answer 503 for passwords and links, name the variable in the log only and write nothing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await setLevel('link')
    const app = createApp(() => getAuthState(env))
    for (const [name, path, body] of [
      ['PASSWORD_PEPPER', '/cai-dat/access/password', {}],
      ['PAGES_HOST', '/cai-dat/links', { days: 1 }],
    ] as const) {
      const request = hubRequest(`/api/pages${path}`, { method: 'POST', jar, body })
      const response = await app.request(request, {}, { ...env, [name]: '' })
      expect(response.status).toBe(503)
      const text = await response.text()
      expect(text).toContain('gate_not_configured')
      expect(text).not.toContain(name)
      expect(errors).toHaveBeenLastCalledWith(`The gate is not configured: ${name}`)
    }
    expect(await ruleOf('cai-dat')).toMatchObject({ visibility: 'link', passwordHash: null })
    expect(await db.select().from(shareLinks)).toEqual([])
  })
})
