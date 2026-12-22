import { describe, expect, it } from 'vitest'
import { createSessionCookie, readSession, type Session } from './cookie.ts'

const SECRET = 'test-only-cookie-secret-0123456789abcdef'
const NOW = 1_800_000_000_000
const SESSION: Session = { kind: 'link', credVersion: 3, expiresAt: NOW + 60_000, linkId: 42 }

const create = (session = SESSION, slug = 'trang-mau', secret = SECRET) =>
  createSessionCookie(secret, slug, session, NOW)
const read = (cookie: string | null, slug = 'trang-mau', now = NOW) => readSession(SECRET, slug, cookie, now)
const pair = (setCookie: string) => setCookie.split(';')[0] as string

describe('the access cookie', () => {
  it('is a host-only, secure, HttpOnly, Lax cookie that ends with the session', async () => {
    const [value, ...attributes] = (await create()).split('; ')
    expect(value).toMatch(/^__Host-dh=1\.link\.3\.1800000060\.42\.[A-Za-z0-9_-]{43}$/)
    expect(attributes).toEqual(['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax', 'Max-Age=60'])
  })

  it('gives the session back for its page, next to other cookies, until it expires', async () => {
    const cookie = pair(await create())
    expect(await read(cookie)).toEqual(SESSION)
    expect(await read(`a=1; ${cookie}; b=2`)).toEqual(SESSION)
    expect(await read(cookie, 'trang-mau', NOW + 59_999)).toEqual(SESSION)
    expect(await read(cookie, 'trang-mau', NOW + 60_000)).toBeNull()
  })

  it('is refused on another page or when another secret signed it', async () => {
    expect(await read(pair(await create()), 'trang-khac')).toBeNull()
    expect(await read(pair(await create(SESSION, 'trang-mau', `${SECRET}x`)))).toBeNull()
  })

  it('is refused when any field or the signature changes', async () => {
    const cookie = pair(await create())
    const fields = cookie.split('.')
    const changes: [number, string][] = [
      [0, '__Host-dh=2'],
      [1, 'owner'],
      [2, '4'],
      [3, '1900000000'],
      [4, '43'],
      [5, 'A'.repeat(43)],
    ]
    for (const [index, value] of changes) {
      expect(await read(fields.with(index, value).join('.')), `field ${index}`).toBeNull()
    }
  })

  it('is not hidden by a name a sibling page can set: only spaces and tabs around a name are dropped', async () => {
    const cookie = pair(await create())
    // Browsers accept these names from another pages.dev page because they do not start with __Host-.
    for (const space of ['\u2000', '\u00a0', '\ufeff']) {
      expect(await read(`${space}__Host-dh=x; ${cookie}`)).toEqual(SESSION)
      expect(await read(`${space}${cookie}`)).toBeNull()
    }
    expect(await read(`a=1;\t ${cookie} `)).toEqual(SESSION)
  })

  it('is refused in any other shape', async () => {
    const cookie = pair(await create())
    const value = cookie.slice('__Host-dh='.length)
    for (const header of [
      null,
      '',
      '__Host-dh=',
      `dh=${value}`,
      `__host-dh=${value}`,
      `${cookie}.x`,
      `${cookie}=`,
      `__Host-dh="${value}"`,
      cookie.replace('.3.', '.03.'),
      cookie.replace('.42.', '.-42.'),
      `${cookie}; ${cookie}`,
    ]) {
      expect(await read(header), String(header)).toBeNull()
    }
  })
})
