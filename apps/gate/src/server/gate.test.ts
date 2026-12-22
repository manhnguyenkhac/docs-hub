// The access matrix (docs/PLAN.md T3.2): which visitor gets which answer on every kind of page.
import { PAGE_INFO_FILE } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAGE_VISIBILITIES } from '../../../../packages/db/src/enums.ts'
import { onRequest } from '../../functions/_middleware.ts'
import { VISIT_WINDOW_MS } from './access-log.ts'
import type { SessionKind } from './cookie.ts'
import { createGate } from './gate.ts'
import { PAGE_INFO_PATH } from './page-cache.ts'
import {
  accessLog,
  addShareLink,
  CONTENT,
  clearDatabase,
  cookieFor,
  env,
  failingDatabase,
  type Gate,
  HOST,
  HUB,
  NAVIGATION,
  OLD_DEPLOYMENT_HOST,
  SLUG,
  SUBRESOURCE,
  send,
  setRule,
} from './test/harness.ts'

let errors: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  await clearDatabase()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const VISITORS = ['nobody', 'owner', 'password', 'link'] as const

// Status of opening a page (a navigation) with a valid cookie of each kind.
const MATRIX = {
  private: { nobody: 302, owner: 200, password: 302, link: 302 },
  password: { nobody: 401, owner: 200, password: 200, link: 401 },
  link: { nobody: 403, owner: 200, password: 403, link: 200 },
  public: { nobody: 200, owner: 200, password: 200, link: 200 },
  gone: { nobody: 410, owner: 410, password: 410, link: 410 },
} as const

const CRED_VERSION = 2

// Cookies that must count for nothing, each wrong in one way only: all but the last carry the current cred_version.
const BAD_COOKIES: [string, (kind: SessionKind) => Promise<string>][] = [
  ['of another page', (kind) => cookieFor(kind, { credVersion: CRED_VERSION, slug: 'trang-khac' })],
  [
    'signed with another secret',
    (kind) => cookieFor(kind, { credVersion: CRED_VERSION, secret: 'another-test-secret-0123456789abcdefgh' }),
  ],
  [
    'with a later expiry written in',
    async (kind) =>
      (await cookieFor(kind, { credVersion: CRED_VERSION })).replace(
        /\.(\d{10})\./,
        (_, expiry) => `.${Number(expiry) + 1}.`,
      ),
  ],
  ['expired', (kind) => cookieFor(kind, { credVersion: CRED_VERSION, expiresAt: Date.now() - 1000 })],
  ['from before the credentials changed', (kind) => cookieFor(kind, { credVersion: CRED_VERSION - 1 })],
]

describe.each(PAGE_VISIBILITIES)('a %s page', (visibility) => {
  const expected = MATRIX[visibility]

  beforeEach(async () => {
    await setRule(visibility, CRED_VERSION)
    await addShareLink({ id: 1, tokenHash: 'a'.repeat(64) })
  })

  async function expectAnswer(url: string, cookie: string | undefined, status: number, label: string) {
    const page = await send(url, { cookie })
    expect(page.status, label).toBe(status)
    const text = await page.text()
    if (status === 200) expect(text, label).toContain(CONTENT)
    else {
      expect(text, label).not.toContain(CONTENT)
      expect(text, label).not.toContain('Trang mẫu')
      expect(text, label).not.toContain(SLUG)
      expect(page.headers.get('Cache-Control'), label).toBe('private, no-store')
    }
    const script = await send(new URL('/data.js', url).href, { cookie, headers: SUBRESOURCE })
    const scriptStatus = status === 200 || status === 410 ? status : 401
    expect(script.status, `${label}, subresource`).toBe(scriptStatus)
    expect(script.headers.get('Location')).toBeNull()
    if (scriptStatus !== 200) expect(await script.text()).not.toContain('bí mật')
  }

  describe.each([
    ['its address', HOST],
    ['an old deployment URL', OLD_DEPLOYMENT_HOST],
  ])('on %s', (_name, host) => {
    it.each(VISITORS)(`answers %s as the matrix says`, async (visitor) => {
      const cookie = visitor === 'nobody' ? undefined : await cookieFor(visitor, { credVersion: CRED_VERSION })
      await expectAnswer(`${host}/`, cookie, expected[visitor], visitor)
    })

    it.each(BAD_COOKIES)('treats a cookie %s like no cookie', async (_label, make) => {
      for (const kind of ['owner', 'password', 'link'] as const) {
        await expectAnswer(`${host}/`, await make(kind), expected.nobody, kind)
      }
    })
  })

  it('answers the same for other paths, the files under /__hub and missing files', async () => {
    for (const path of ['/sub/chi-tiet', '/data.js', '/__hub/page.json', '/khong-co', '//data.js']) {
      const response = await send(`${HOST}${path}`)
      const open = path === '/khong-co' ? 404 : 200
      expect(response.status, path).toBe(expected.nobody === 200 ? open : expected.nobody)
    }
  })

  it('has no other paths under /__hub', async () => {
    const cookie = await cookieFor('owner', { credVersion: CRED_VERSION })
    for (const path of ['/__hub', '/__hub/', '/__hub/khac', '/__hub/page.json/x', '/__hub/sync', '/__hub/sync/khac']) {
      const response = await send(path, { cookie })
      expect(response.status, path).toBe(visibility === 'gone' ? 410 : 404)
    }
  })
})

describe('a page without a rule', () => {
  it('is private with cred_version 1', async () => {
    const refused = await send('/sub/chi-tiet?xem=1')
    expect(refused.status).toBe(302)
    expect(refused.headers.get('Location')).toBe(`${HUB}/go/trang-mau?to=%2Fsub%2Fchi-tiet`)
    expect((await send('/', { cookie: await cookieFor('owner') })).status).toBe(200)
    expect((await send('/', { cookie: await cookieFor('owner', { credVersion: 2 }) })).status).toBe(302)
  })
})

describe('what counts as opening a page', () => {
  it('only redirects navigations to the hub', async () => {
    for (const [visitor, status] of [
      [{ headers: NAVIGATION }, 302],
      [{ headers: NAVIGATION, method: 'HEAD' }, 302],
      [{ headers: { Accept: 'text/html,*/*;q=0.8' } }, 302],
      [{ headers: SUBRESOURCE }, 401],
      [{ headers: { 'Sec-Fetch-Mode': 'cors', Accept: 'text/html' } }, 401],
      [{ headers: { Accept: '*/*' } }, 401],
      [{ headers: {} }, 401],
      [{ headers: NAVIGATION, method: 'POST' }, 401],
      [{ headers: { 'Sec-Fetch-Mode': 'cors' }, method: 'OPTIONS' }, 401],
    ] as const) {
      const response = await send('/', visitor)
      expect(response.status, JSON.stringify(visitor)).toBe(status)
      expect(response.headers.has('Location')).toBe(status === 302)
    }
  })

  it('sends no body to HEAD', async () => {
    await setRule('password')
    const refused = await send('/', { method: 'HEAD' })
    expect([refused.status, await refused.text()]).toEqual([401, ''])
    const opened = await send('/', { method: 'HEAD', cookie: await cookieFor('owner') })
    expect([opened.status, await opened.text()]).toEqual([200, ''])
  })
})

describe('headers of a protected file', () => {
  it('are the gate’s own, whatever the page’s _headers say', async () => {
    const cookie = await cookieFor('owner')
    // The sample site's _headers really set them: the same file on a public page shows it.
    await setRule('public')
    const asPublic = await send('/data.js')
    expect(asPublic.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(asPublic.headers.get('Set-Cookie')).toContain('__Host-dh=page')
    expect(asPublic.headers.get('Cache-Control')).toBe('public, max-age=31536000')

    await setRule('private')
    for (const path of ['/', '/data.js', '/khong-co', '/sub/chi-tiet.html', '/__hub/page.json']) {
      const { headers } = await send(path, { cookie })
      expect(headers.get('Cache-Control'), path).toBe('private, no-store')
      expect(headers.get('X-Robots-Tag'), path).toBe('noindex')
      expect(headers.get('Referrer-Policy'), path).toBe('no-referrer')
      expect(headers.get('X-Content-Type-Options'), path).toBe('nosniff')
      expect(headers.get('Cross-Origin-Resource-Policy'), path).toBe('same-origin')
      // The page's policy stays and the gate's stands next to it.
      expect(headers.get('Content-Security-Policy'), path).toBe(`default-src 'self', frame-ancestors ${HUB}`)
      const leaked = [...headers.keys()].filter((name) =>
        /^(access-control-.*|set-cookie|link|etag|last-modified|expires|.*cdn-cache-control)$/.test(name),
      )
      expect(leaked, path).toEqual([])
    }
  })

  it('never answer 304 or a part of the file', async () => {
    const etag = (await env.ASSETS.fetch(`${HOST}/data.js`)).headers.get('ETag') ?? ''
    expect((await env.ASSETS.fetch(`${HOST}/data.js`, { headers: { 'If-None-Match': etag } })).status).toBe(304)
    const headers = { ...SUBRESOURCE, 'If-None-Match': etag, Range: 'bytes=0-3' }
    const opened = await send('/data.js', { cookie: await cookieFor('owner'), headers })
    expect(opened.status).toBe(200)
    expect(await opened.text()).toContain('bí mật')
    const refused = await send('/data.js', { headers })
    expect(refused.status).toBe(401)
    expect(refused.headers.get('ETag')).toBeNull()
  })

  it('leave a public page alone', async () => {
    await setRule('public')
    const { headers } = await send('/')
    expect(headers.get('Content-Security-Policy')).toBe("default-src 'self'")
    expect(headers.get('X-Robots-Tag')).toBe('all')
  })
})

describe('the asset server', () => {
  /**
   * As its code reads (pages-shared asset-server, bundled in wrangler): what it served stays in a cache for a week under
   * the whole URL, and comes back from there before a 404. Here that cache outlives the deployment.
   */
  const deployment = (commit: string, files: Record<string, string>, kept: Map<string, string>, asked: string[]) => ({
    fetch: async (input: RequestInfo) => {
      const { url } = new Request(input)
      const { pathname } = new URL(url)
      if (pathname === PAGE_INFO_PATH) return Response.json({ slug: SLUG, commit })
      asked.push(url)
      const file = files[pathname] ?? kept.get(url)
      if (file === undefined) return new Response('Không có', { status: 404 })
      kept.set(url, file)
      return new Response(file)
    },
  })

  it.each(['private', 'public'] as const)(
    'keeps no file of an older deployment readable on a %s page',
    async (rule) => {
      await setRule(rule)
      const cookie = await cookieFor('owner')
      const kept = new Map<string, string>()
      const asked: string[] = []
      const old = { ASSETS: deployment('a'.repeat(40), { '/cu.txt': 'bản cũ' }, kept, asked) }
      expect(await (await send('/cu.txt?v=1', { cookie, env: old })).text()).toBe('bản cũ')
      const current = { ASSETS: deployment('b'.repeat(40), {}, kept, asked) }
      expect((await send('/cu.txt?v=1', { cookie, env: current })).status).toBe(404)
      // The page's own query reaches the asset server as it was sent.
      expect(asked.map((url) => new URL(url).searchParams.get('v'))).toEqual(['1', '1'])
    },
  )

  it('gives redirects the address the page itself would get', async () => {
    const cookie = await cookieFor('owner')
    for (const rule of ['private', 'public'] as const) {
      await setRule(rule)
      for (const path of [
        '/sub/chi-tiet.html',
        '/sub/chi-tiet.html?xem=1&b=a%20b',
        '/sub/chi-tiet.html?',
        '/index.html?x',
      ]) {
        const direct = await env.ASSETS.fetch(`${HOST}${path}`, { redirect: 'manual' })
        expect(direct.status, path).toBe(308)
        const response = await send(path, { cookie })
        const answer = [response.status, response.headers.get('Location')]
        expect(answer, `${rule} ${path}`).toEqual([308, direct.headers.get('Location')])
      }
    }
  })
})

describe('pages the gate writes', () => {
  it('are Vietnamese, never cached or indexed, run no script and can only be framed by the hub', async () => {
    for (const visibility of ['password', 'link', 'gone'] as const) {
      await setRule(visibility)
      const response = await send('/')
      const html = await response.text()
      expect(html).toContain('<html lang="vi">')
      expect(html).not.toContain('<script')
      const csp = response.headers.get('Content-Security-Policy') ?? ''
      expect(csp).toContain("default-src 'none'")
      expect(csp).toContain(`frame-ancestors ${HUB}`)
      const nonce = /style-src 'nonce-([\w-]+)'/.exec(csp)?.[1]
      expect(html).toContain(`<style nonce="${nonce}">`)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex')
    }
  })

  it('escape the path they send back', async () => {
    await setRule('password')
    const html = await (await send('/"><b>x')).text()
    expect(html).not.toContain('<b>')
    // `'` is not escaped by the URL parser, so it must stay harmless in a double-quoted attribute.
    expect(await (await send("/a'b&c")).text()).toContain(`value="/a'b&amp;c"`)
  })
})

describe('access log', () => {
  it('gets one row per document of a page that is not public, without the query', async () => {
    const cookie = await cookieFor('owner')
    await send('/sub/chi-tiet?k=bi-mat&xem=1', { cookie })
    await send('/?k=bi-mat')
    expect(await accessLog()).toEqual([
      { slug: SLUG, kind: 'owner', path: '/sub/chi-tiet', ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { slug: SLUG, kind: 'denied', path: '/', ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ])
  })

  it('gets nothing for subresources, redirects to the clean URL, HEAD and public pages', async () => {
    const cookie = await cookieFor('owner')
    await send('/data.js', { cookie, headers: SUBRESOURCE })
    await send('/data.js', { headers: SUBRESOURCE })
    await send('/data.js', { cookie })
    await send('/sub/chi-tiet.html', { cookie })
    await send('/', { cookie, method: 'HEAD' })
    await setRule('public')
    await send('/')
    expect(await accessLog()).toEqual([])
  })

  it('records visits to a page that was taken down', async () => {
    await setRule('gone')
    await send('/')
    expect(await accessLog()).toMatchObject([{ kind: 'denied', path: '/' }])
  })

  const NOW = 1_900_000_020_000
  const from = (index: number) => ({ ...NAVIGATION, 'CF-Connecting-IP': `198.51.100.${index}` })
  const kinds = async () => (await accessLog()).map(({ kind }) => kind)

  it.each(['iframe', 'frame', 'embed', 'object', 'fencedframe'])(
    'gets nothing for a document that a page loads as %s',
    async (dest) => {
      const headers = { ...NAVIGATION, 'Sec-Fetch-Dest': dest }
      expect((await send('/', { cookie: await cookieFor('owner'), headers })).status).toBe(200)
      await send('/', { headers })
      await setRule('gone')
      await send('/', { headers })
      expect(await accessLog()).toEqual([])
    },
  )

  it('gets a row for a visit that the page passes on through its service worker, not for a fetch', async () => {
    const cookie = await cookieFor('owner')
    const fetched = { Accept: 'text/html', 'Sec-Fetch-Dest': 'empty' }
    for (const mode of ['cors', 'same-origin'])
      await send('/', { cookie, headers: { ...fetched, 'Sec-Fetch-Mode': mode } })
    expect(await accessLog()).toEqual([])
    await send('/', { cookie, headers: { ...NAVIGATION, 'Sec-Fetch-Dest': 'empty' } })
    expect(await kinds()).toEqual(['owner'])
  })

  it('gets a row from a browser that sends no Sec-Fetch headers', async () => {
    await send('/', { cookie: await cookieFor('owner'), headers: { Accept: 'text/html' } })
    expect(await kinds()).toEqual(['owner'])
  })

  it('gets one row per network and kind from an isolate: a minute for refusals, 10 minutes for visits', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const gate = createGate()
    const cookie = await cookieFor('owner', { expiresAt: NOW + 3_600_000 })
    for (const path of ['/', '/', '/sub/chi-tiet']) await send(path, { gate, cookie, headers: from(1) })
    expect(await accessLog()).toMatchObject([{ kind: 'owner', path: '/' }])
    await send('/', { gate, headers: from(1) })
    await send('/', { gate, cookie, headers: from(2) })
    expect(await kinds()).toEqual(['owner', 'denied', 'owner'])
    vi.mocked(Date.now).mockReturnValue(NOW + VISIT_WINDOW_MS - 1)
    await send('/', { gate, cookie, headers: from(1) })
    await send('/', { gate, headers: from(1) })
    expect(await kinds()).toEqual(['owner', 'denied', 'owner', 'denied'])
    vi.mocked(Date.now).mockReturnValue(NOW + VISIT_WINDOW_MS)
    await send('/', { gate, cookie, headers: from(1) })
    expect(await kinds()).toEqual(['owner', 'denied', 'owner', 'denied', 'owner'])
  })

  it.each(['password', 'link'] as const)(
    'gets one row in ten minutes from a visitor with a %s cookie',
    async (kind) => {
      await setRule(kind)
      await addShareLink({ id: 1, tokenHash: 'a'.repeat(64) })
      const gate = createGate()
      const cookie = await cookieFor(kind)
      for (let index = 0; index < 3; index++) expect((await send('/', { gate, cookie })).status).toBe(200)
      expect(await kinds()).toEqual([kind])
    },
  )

  describe('of refusals', () => {
    beforeEach(() => {
      vi.spyOn(Date, 'now').mockReturnValue(NOW)
    })

    it('has one row per network and minute, whatever the path', async () => {
      const gate = createGate()
      for (const path of ['/', '/khac', '/']) await send(path, { gate, headers: from(1) })
      await send('/', { gate, headers: from(2) })
      expect((await accessLog()).map(({ path }) => path)).toEqual(['/', '/'])
      vi.mocked(Date.now).mockReturnValue(NOW + 60_000)
      await send('/sau', { gate, headers: from(1) })
      expect((await accessLog()).map(({ path }) => path)).toEqual(['/', '/', '/sau'])
    })

    it('keeps only the start of a long path: 100 characters of a refusal, 200 of a visit', async () => {
      // Short parts: this visit looks for the file, and Linux refuses a name of more than 255 characters.
      await send(`/${'x'.repeat(600)}`)
      await send('/yyyyyyyyy'.repeat(60), { cookie: await cookieFor('owner') })
      expect((await accessLog()).map(({ kind, path }) => `${kind} ${path.length}`)).toEqual(['denied 100', 'owner 200'])
    })

    it('asks D1 for no more than the limit in one isolate, and still writes visits', async () => {
      const gate = createGate()
      const cookie = await cookieFor('owner', { expiresAt: NOW + 600_000 })
      for (let index = 1; index <= 5; index++) await send('/', { gate, headers: from(index) })
      expect(await kinds()).toEqual(Array(3).fill('denied'))
      await env.DB.prepare('DELETE FROM access_log').run()
      await send('/', { gate, headers: from(6) })
      await send('/', { gate, cookie, headers: from(7) })
      expect(await kinds()).toEqual(['owner'])
      vi.mocked(Date.now).mockReturnValue(NOW + 60_000)
      await send('/', { gate, headers: from(8) })
      expect(await kinds()).toEqual(['owner', 'denied'])
    })

    it('stops at 3 rows per minute over all isolates and pages; visits have one row per network in 10 minutes', async () => {
      await env.DB.prepare("INSERT INTO access_log (slug, at, kind, path) VALUES ('trang-khac', ?, 'denied', '/')")
        .bind(NOW - 1000)
        .run()
      // Every request below meets a new isolate.
      for (let index = 1; index <= 7; index++) await send('/', { headers: from(index) })
      expect(await kinds()).toEqual(Array(3).fill('denied'))
      const cookie = await cookieFor('owner', { expiresAt: NOW + 3_600_000 })
      for (let index = 0; index < 2; index++) await send('/', { cookie })
      await send('/', { cookie, headers: from(9) })
      expect((await kinds()).slice(3)).toEqual(['owner', 'owner'])
      vi.mocked(Date.now).mockReturnValue(NOW + 60_000)
      await send('/', { headers: from(1) })
      expect((await kinds()).slice(5)).toEqual(['denied'])
      vi.mocked(Date.now).mockReturnValue(NOW + VISIT_WINDOW_MS)
      await send('/', { cookie })
      expect((await kinds()).slice(6)).toEqual(['owner'])
    })
  })

  it('neither opens nor blocks anything when it cannot be written', async () => {
    const broken = { DB: failingDatabase(/access_log/) }
    const opened = await send('/', { cookie: await cookieFor('owner'), env: broken })
    expect(opened.status).toBe(200)
    expect((await send('/', { env: broken })).status).toBe(302)
    expect(errors).toHaveBeenCalledWith('gate: access log failed: Error')
  })
})

describe('when the gate cannot decide', () => {
  const SETTINGS: [string, Record<string, unknown>][] = [
    ['no COOKIE_SECRET', { COOKIE_SECRET: undefined }],
    ['a short COOKIE_SECRET', { COOKIE_SECRET: 'short' }],
    ['no GRANT_SECRET', { GRANT_SECRET: '' }],
    ['no PASSWORD_PEPPER', { PASSWORD_PEPPER: undefined }],
    ['no HUB_URL', { HUB_URL: undefined }],
    ['an http HUB_URL', { HUB_URL: 'http://hub.test' }],
    ['no database binding', { DB: undefined }],
    ['a failing database', { DB: failingDatabase(/./) }],
    ['no page.json', { ASSETS: { fetch: async () => new Response('Not found', { status: 404 }) } }],
    ['index.html in place of page.json', { ASSETS: { fetch: async () => new Response('<!doctype html>') } }],
    ['a page.json without a slug', { ASSETS: { fetch: async () => Response.json({ commit: '0'.repeat(40) }) } }],
    ['a page.json with another kind of slug', { ASSETS: { fetch: async () => Response.json({ slug: '../x' }) } }],
    ['no asset server', { ASSETS: undefined }],
  ]

  it.each(SETTINGS)('refuses everybody with %s, even on a public page', async (_name, broken) => {
    await setRule('public')
    const cookie = await cookieFor('owner')
    for (const visitor of [{}, { cookie }, { cookie, headers: SUBRESOURCE }]) {
      const response = await send('/', { ...visitor, env: broken })
      expect(response.status).toBe(503)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(await response.text()).not.toContain(CONTENT)
    }
  })

  it('refuses an unknown visibility', async () => {
    await setRule('friends')
    expect((await send('/', { cookie: await cookieFor('owner') })).status).toBe(503)
    expect(errors).toHaveBeenCalledWith('gate: refused a request: page_access has an unknown visibility')
  })

  it('logs neither the query nor the statement that failed', async () => {
    await send('/?k=bi-mat', { env: { DB: failingDatabase(/./) } })
    expect(errors.mock.calls).toEqual([['gate: refused a request: Error']])
  })

  it('remembers no failure', async () => {
    const gate = createGate()
    const cookie = await cookieFor('owner')
    expect((await send('/', { gate, cookie, env: { DB: failingDatabase(/./) } })).status).toBe(503)
    expect((await send('/', { gate, cookie, env: { ASSETS: undefined } })).status).toBe(503)
    expect((await send('/', { gate, cookie })).status).toBe(200)
  })
})

describe('the rule cache', () => {
  const START = 1_900_000_000_000
  let gate: Gate

  beforeEach(() => {
    gate = createGate()
    vi.spyOn(Date, 'now').mockReturnValue(START)
  })
  const at = (ms: number) => vi.mocked(Date.now).mockReturnValue(START + ms)

  it('is asked again after 30 seconds', async () => {
    await setRule('public')
    expect((await send('/', { gate })).status).toBe(200)
    await setRule('gone')
    at(29_999)
    expect((await send('/', { gate })).status).toBe(200)
    at(30_000)
    expect((await send('/', { gate })).status).toBe(410)
  })

  it('never outlives its 30 seconds when the database fails', async () => {
    await setRule('public')
    expect((await send('/', { gate })).status).toBe(200)
    at(30_000)
    expect((await send('/', { gate, env: { DB: failingDatabase(/./) } })).status).toBe(503)
  })

  it('is skipped for a signed cookie that does not fit, so a new password never loops', async () => {
    await setRule('private', 1)
    const gates = [gate, createGate()]
    for (const each of gates) expect((await send('/', { gate: each })).status).toBe(302)
    // The owner sets a password (cred_version 2); another isolate makes the cookie.
    await setRule('password', 2)
    const [first, second] = gates
    expect((await send('/', { gate: first, cookie: await cookieFor('owner', { credVersion: 2 }) })).status).toBe(200)
    expect((await send('/', { gate: second, cookie: await cookieFor('password', { credVersion: 2 }) })).status).toBe(
      200,
    )
  })
})

it('finds the slug where prepare-site writes it', () => {
  expect(PAGE_INFO_PATH).toBe(`/${PAGE_INFO_FILE}`)
})

it('is what Pages runs for every path', async () => {
  const response = await send('/', { gate: onRequest as unknown as Gate })
  expect(response.status).toBe(302)
})
