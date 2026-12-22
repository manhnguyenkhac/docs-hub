// Owner grants (docs/PLAN.md T3.3): the hub signs, the gate takes each one once.
import { signGrant } from '@docs-hub/shared/gate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  accessLog,
  CONTENT,
  clearDatabase,
  cookiePair,
  env,
  failingDatabase,
  HUB,
  NAVIGATION,
  send,
  setRule,
} from './test/harness.ts'

const NOW = 1_900_000_000_000

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await clearDatabase()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const grantFor = (slug = 'trang-mau', secret = env.GRANT_SECRET) => signGrant(secret, slug, NOW)
const grantUrl = (grant: string, to = '/') => `/__hub/grant?${new URLSearchParams({ t: grant, to })}`

async function expectRefused(response: Response, to = '%2F') {
  expect(response.status).toBe(403)
  expect(response.headers.get('Set-Cookie')).toBeNull()
  // A link to try again, never a redirect: a grant that keeps failing must not loop.
  expect(response.headers.get('Location')).toBeNull()
  expect(await response.text()).toContain(`href="${HUB}/go/trang-mau?to=${to}"`)
}

describe('GET /__hub/grant', () => {
  it('opens the page for the owner for 7 days', async () => {
    await setRule('private', 4)
    const response = await send(grantUrl(await grantFor(), '/sub/chi-tiet'))
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe('/sub/chi-tiet')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    const setCookie = response.headers.get('Set-Cookie') ?? ''
    expect(setCookie).toContain('__Host-dh=1.owner.4.')
    expect(setCookie).toContain(`Max-Age=${7 * 24 * 60 * 60}`)

    const cookie = cookiePair(setCookie)
    expect(await (await send('/sub/chi-tiet', { cookie })).text()).toContain(CONTENT)
    vi.mocked(Date.now).mockReturnValue(NOW + 7 * 24 * 60 * 60 * 1000)
    expect((await send('/sub/chi-tiet', { cookie })).status).toBe(302)
  })

  it.each(['password', 'link', 'public'])('gives the owner cookie on a %s page too', async (visibility) => {
    await setRule(visibility)
    expect((await send(grantUrl(await grantFor()))).headers.get('Set-Cookie')).toContain('__Host-dh=1.owner.1.')
  })

  it('works once', async () => {
    const url = grantUrl(await grantFor())
    expect((await send(url)).status).toBe(302)
    await expectRefused(await send(url))
    const { results } = await env.DB.prepare('SELECT expires_at FROM used_grants').all()
    expect(results).toEqual([{ expires_at: NOW + 60_000 }])
  })

  it('lets one of two requests at the same moment win', async () => {
    const url = grantUrl(await grantFor())
    const statuses = (await Promise.all([send(url), send(url)])).map((response) => response.status)
    expect(statuses.sort()).toEqual([302, 403])
  })

  it('refuses a grant after 60 seconds, for another page, from another secret, changed or missing', async () => {
    const grant = await grantFor()
    await expectRefused(await send(grantUrl(await grantFor('trang-khac'))))
    await expectRefused(await send(grantUrl(await grantFor('trang-mau', 'another-test-secret-0123456789abcdefgh'))))
    await expectRefused(await send(grantUrl(`${grant}x`)))
    await expectRefused(await send('/__hub/grant'))
    vi.mocked(Date.now).mockReturnValue(NOW + 60_000)
    await expectRefused(await send(grantUrl(grant, '/sub/chi-tiet')), '%2Fsub%2Fchi-tiet')
    const { results } = await env.DB.prepare('SELECT jti FROM used_grants').all()
    expect(results).toEqual([])
    // 3 of the 4 refusals in the first minute (the limit of the log), and the one after it.
    expect((await accessLog()).map((row) => `${row.kind} ${row.path}`)).toEqual(Array(4).fill('denied /__hub/grant'))
  })

  it('opens nothing when signed before the other devices were signed out; one signed a second later works', async () => {
    const signOut = NOW / 1000
    await setRule('private', signOut)
    await expectRefused(await send(grantUrl(await grantFor())))
    expect(await accessLog()).toMatchObject([{ kind: 'denied', path: '/__hub/grant' }])
    vi.mocked(Date.now).mockReturnValue(NOW + 1000)
    const later = await signGrant(env.GRANT_SECRET, 'trang-mau', NOW + 1000)
    const response = await send(grantUrl(later))
    expect(response.status).toBe(302)
    expect(response.headers.get('Set-Cookie')).toContain(`__Host-dh=1.owner.${signOut}.`)
  })

  it.each(['empty', 'iframe'])('logs a refused and a used grant that a script sends as %s', async (dest) => {
    const headers = { ...NAVIGATION, 'Sec-Fetch-Dest': dest }
    await expectRefused(await send('/__hub/grant?t=x', { headers }))
    const url = grantUrl(await grantFor())
    expect((await send(url, { headers })).status).toBe(302)
    expect(await accessLog()).toHaveLength(1)
    await expectRefused(await send(url, { headers }))
    expect((await accessLog()).map((row) => `${row.kind} ${row.path}`)).toEqual(Array(2).fill('denied /__hub/grant'))
    // The limit of the log still holds.
    for (let index = 0; index < 3; index++) await expectRefused(await send(url, { headers }))
    expect(await accessLog()).toHaveLength(3)
  })

  it.each(['https://evil.example/', '//evil.example/', '/..//evil.example', '/__hub/grant'])(
    'never leaves the page for %s',
    async (to) => {
      expect((await send(grantUrl(await grantFor(), to))).headers.get('Location')).toBe('/')
    },
  )

  it('is not used up by a prefetch, HEAD or another method', async () => {
    const url = grantUrl(await grantFor())
    for (const [visitor, status] of [
      [{ headers: { ...NAVIGATION, 'Sec-Purpose': 'prefetch;prerender' } }, 503],
      [{ headers: { ...NAVIGATION, Purpose: 'prefetch' } }, 503],
      [{ method: 'HEAD' }, 405],
      [{ method: 'POST' }, 405],
    ] as const) {
      const response = await send(url, visitor)
      expect(response.status).toBe(status)
      expect(response.headers.get('Set-Cookie')).toBeNull()
    }
    expect((await send(url)).status).toBe(302)
  })

  it('refuses when the used grant cannot be stored', async () => {
    const response = await send(grantUrl(await grantFor()), { env: { DB: failingDatabase(/used_grants/) } })
    expect(response.status).toBe(503)
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })

  it('opens nothing on a page that was taken down', async () => {
    await setRule('gone')
    const response = await send(grantUrl(await grantFor()))
    expect(response.status).toBe(410)
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })
})
