// Share links (docs/PLAN.md T3.5): `?k=<token>` opens a `link` page until the link expires or is revoked.
import { generateShareToken, sha256Hex } from '@docs-hub/shared/gate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGate } from './gate.ts'
import {
  accessLog,
  addShareLink,
  CONTENT,
  clearDatabase,
  cookieFor,
  cookiePair,
  env,
  failingDatabase,
  HOST,
  NAVIGATION,
  SUBRESOURCE,
  send,
  setRule,
} from './test/harness.ts'

const NOW = 1_900_000_000_000
const DAY = 24 * 60 * 60 * 1000
const TOKEN = generateShareToken()

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await clearDatabase()
  await setRule('link', 3)
})
afterEach(() => {
  vi.restoreAllMocks()
})

const at = (ms: number) => vi.mocked(Date.now).mockReturnValue(NOW + ms)
const share = async (
  link: { id?: number; slug?: string; expiresAt?: number; revokedAt?: number } = {},
  token = TOKEN,
) => addShareLink({ id: 7, expiresAt: NOW + 2 * DAY, ...link, tokenHash: await sha256Hex(token) })
const uses = () =>
  env.DB.prepare('SELECT use_count, last_used_at FROM share_links WHERE id = 7').first<{
    use_count: number
    last_used_at: number | null
  }>()

describe('a share link', () => {
  it('sets a cookie until it expires, disappears from the address and opens the page', async () => {
    await share()
    const response = await send(`/sub/chi-tiet?xem=a%20b&k=${TOKEN}&trong`)
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe(`${HOST}/sub/chi-tiet?xem=a%20b&trong`)
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    const setCookie = response.headers.get('Set-Cookie') ?? ''
    expect(setCookie).toContain('__Host-dh=1.link.3.')
    expect(setCookie).toContain(`Max-Age=${(2 * DAY) / 1000}`)
    expect(await uses()).toEqual({ use_count: 1, last_used_at: NOW })

    const page = await send('/sub/chi-tiet', { cookie: cookiePair(setCookie) })
    expect(await page.text()).toContain(CONTENT)
    expect(await accessLog()).toMatchObject([{ kind: 'link', path: '/sub/chi-tiet' }])
  })

  it('gives at most 7 days', async () => {
    await share({ expiresAt: NOW + 90 * DAY })
    expect((await send(`/?k=${TOKEN}`)).headers.get('Set-Cookie')).toContain(`Max-Age=${(7 * DAY) / 1000}`)
  })

  it('is refused in the same words when it is expired, revoked, of another page or unknown', async () => {
    await share({ expiresAt: NOW })
    await share({ id: 8, revokedAt: NOW - 1 }, `${'B'.repeat(43)}`)
    await share({ id: 9, slug: 'trang-khac' }, `${'C'.repeat(43)}`)
    const withoutNonce = async (response: Response) => (await response.text()).replace(/nonce="[^"]+"/, '')
    const none = await withoutNonce(await send('/'))
    expect(none).toContain('link chia sẻ còn hiệu lực')
    for (const token of [TOKEN, 'B'.repeat(43), 'C'.repeat(43), 'D'.repeat(43), 'short', '']) {
      const response = await send(`/?k=${token}`)
      expect(response.status, token).toBe(403)
      expect(response.headers.get('Set-Cookie'), token).toBeNull()
      expect(await withoutNonce(response), token).toBe(none)
    }
    expect(JSON.stringify(await accessLog())).not.toContain('k=')
  })

  it('does not look up something that cannot be a token', async () => {
    const response = await send('/?k=short', { env: { DB: failingDatabase(/share_links/) } })
    expect(response.status).toBe(403)
  })

  it('only counts on a link page', async () => {
    await share()
    for (const [visibility, status] of [
      ['private', 302],
      ['password', 401],
    ] as const) {
      await setRule(visibility, 3)
      const response = await send(`/?k=${TOKEN}`)
      expect(response.status).toBe(status)
      expect(response.headers.get('Set-Cookie')).toBeNull()
    }
    expect((await uses())?.use_count).toBe(0)
  })

  it('works right after the owner shared a page that was private', async () => {
    const gate = createGate()
    await setRule('private', 3)
    expect((await send('/', { gate })).status).toBe(302)
    await setRule('link', 3)
    await share()
    expect((await send(`/?k=${TOKEN}`, { gate })).headers.get('Set-Cookie')).toContain('__Host-dh=1.link.3.')
  })

  it('cannot lead to another site', async () => {
    await share()
    const response = await send(`${HOST}//evil.example/?k=${TOKEN}`)
    expect(new URL(response.headers.get('Location') ?? '', HOST).origin).toBe(HOST)
  })

  it('still opens when the use cannot be counted', async () => {
    await share()
    const response = await send(`/?k=${TOKEN}`, { env: { DB: failingDatabase(/UPDATE share_links/) } })
    expect(response.headers.get('Set-Cookie')).toContain('__Host-dh=1.link.3.')
  })

  it('opens nothing when it cannot be checked', async () => {
    await share()
    const response = await send(`/?k=${TOKEN}`, { env: { DB: failingDatabase(/share_links/) } })
    expect(response.status).toBe(503)
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })
})

describe('a visitor who already has a cookie', () => {
  it('keeps the owner cookie when trying a link', async () => {
    await share()
    const response = await send(`/?k=${TOKEN}`, { cookie: await cookieFor('owner', { credVersion: 3 }) })
    expect(response.headers.get('Location')).toBe(`${HOST}/`)
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect((await uses())?.use_count).toBe(0)
  })

  it('is not thrown out by a dead link, but does not get a new cookie either', async () => {
    await share()
    const cookie = await cookieFor('link', { credVersion: 3, linkId: 7 })
    const response = await send(`/?k=${'D'.repeat(43)}`, { cookie })
    expect([response.status, response.headers.get('Location')]).toEqual([302, `${HOST}/`])
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })
})

describe('the cookie of a share link', () => {
  it('stops within 30 seconds after the link is revoked', async () => {
    await share()
    const gate = createGate()
    const cookie = cookiePair((await send(`/?k=${TOKEN}`, { gate })).headers.get('Set-Cookie'))
    expect((await send('/', { gate, cookie })).status).toBe(200)
    await env.DB.prepare('UPDATE share_links SET revoked_at = ? WHERE id = 7').bind(NOW).run()
    expect((await send('/', { cookie })).status).toBe(403)
    at(30_000)
    expect((await send('/', { gate, cookie })).status).toBe(403)
    expect((await send('/data.js', { gate, cookie, headers: SUBRESOURCE })).status).toBe(401)
  })

  it('stops when the link is shortened or deleted, and belongs to its page', async () => {
    await share()
    const cookie = await cookieFor('link', { credVersion: 3, linkId: 7, expiresAt: NOW + DAY })
    expect((await send('/', { cookie })).status).toBe(200)
    await env.DB.prepare('UPDATE share_links SET expires_at = ? WHERE id = 7').bind(NOW).run()
    expect((await send('/', { cookie })).status).toBe(403)
    await env.DB.prepare("UPDATE share_links SET expires_at = ?, slug = 'trang-khac' WHERE id = 7")
      .bind(NOW + DAY)
      .run()
    expect((await send('/', { cookie })).status).toBe(403)
    await env.DB.prepare('DELETE FROM share_links').run()
    expect((await send('/', { cookie })).status).toBe(403)
  })

  it('cannot be used when the link cannot be checked', async () => {
    const cookie = await cookieFor('link', { credVersion: 3, linkId: 7 })
    const response = await send('/', { cookie, headers: NAVIGATION, env: { DB: failingDatabase(/share_links/) } })
    expect(response.status).toBe(503)
  })
})
