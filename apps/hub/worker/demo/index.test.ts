/// <reference types="vite/client" />
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { ACCESS_KINDS, accessLog, createDb, pages, pageVersions } from '@docs-hub/db'
import { afterAll, describe, expect, it, vi } from 'vitest'
import hubConfig from '../../wrangler.jsonc?raw'
import { CookieJar } from '../test/auth-flow.ts'
import demo, { type DemoEnv } from './index.ts'
import { SAMPLE_PAGES } from './sample-pages.ts'

const HUB = 'http://localhost:5186'
const SPA_SCRIPT = 'open("https://github.com/login/oauth/authorize")'
const DEMO_ENV: DemoEnv = {
  DB: env.DB,
  ASSETS: { fetch: async () => new Response(SPA_SCRIPT) } as unknown as Fetcher,
  DEPLOY_DELAY_MS: '0',
}

// The demo replaces the global fetch of its process.
vi.stubGlobal('fetch', globalThis.fetch)
afterAll(() => {
  vi.unstubAllGlobals()
})

async function get(url: string, init: RequestInit = {}): Promise<Response> {
  const ctx = createExecutionContext()
  const request = new Request(url, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>
  const response = await demo.fetch(request, DEMO_ENV, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

describe('the demo and production', () => {
  const sources: Record<string, string> = import.meta.glob('../**/*.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  })
  /** Local helpers: the demo itself, the measurement Worker and the fakes of the tests. */
  const isLocal = (path: string) => /^\.\/|^\.\.\/(measure|test)\//.test(path) || path.endsWith('.test.ts')

  /** `from '…'`, a bare `import '…'` and `import('…')`, with either quote. */
  const LOCAL_IMPORT = /(?:\bfrom|\bimport\s*\(?)\s*(['"])[^'"]*\/(?:demo|measure|test)\/[^'"]*\1/

  it.each([
    "import demo from '../demo/index.ts'",
    "export { seed } from './demo/seed.ts'",
    "import '../demo/index.ts'",
    "const demo = await import('../demo/index.ts')",
    'import { fake } from "../test/fake-content-repo.ts"',
  ])('%s counts as an import of it', (source) => {
    expect(source).toMatch(LOCAL_IMPORT)
  })

  it('no module of the production Worker imports the demo, the measurement or a fake', () => {
    const production = Object.entries(sources).filter(([path]) => !isLocal(path))
    expect(production.map(([path]) => path)).toContain('../index.ts')
    for (const [path, source] of production) {
      expect(source.match(LOCAL_IMPORT), path).toBeNull()
    }
  })

  it('the production config starts another entry and does not name the demo', () => {
    expect(hubConfig).toContain('"main": "worker/index.ts"')
    expect(hubConfig).not.toContain('demo')
  })

  it.each([
    'https://docs-hub.example',
    'http://127.0.0.1:5186',
    'http://a.b.localhost:5186',
    'http://hub.localhost:5186',
  ])('refuses to answer on %s', async (origin) => {
    expect((await get(`${origin}/api/health`)).status).toBe(403)
  })
})

describe('the demo', () => {
  it('starts with the sample pages, each of them deployed', async () => {
    expect((await get(`${HUB}/api/health`)).status).toBe(200)
    const db = createDb(env.DB)
    const slugs = await db.select({ slug: pages.slug }).from(pages)
    expect(slugs.map(({ slug }) => slug).sort()).toEqual(SAMPLE_PAGES.map(({ slug }) => slug).sort())
    const versions = await db.select({ status: pageVersions.deployStatus }).from(pageVersions)
    expect(versions).toHaveLength(SAMPLE_PAGES.reduce((sum, page) => sum + page.versions.length, 0))
    expect(new Set(versions.map(({ status }) => status))).toEqual(new Set(['live']))
  })

  it('has visits of every kind to look at', async () => {
    await get(`${HUB}/api/health`)
    const kinds = await createDb(env.DB).select({ kind: accessLog.kind }).from(accessLog)
    expect(new Set(kinds.map(({ kind }) => kind))).toEqual(new Set(ACCESS_KINDS))
  })

  it('puts the gate in front of every page', async () => {
    const open = await get('http://vuon-rau.localhost:5186/')
    expect(await open.text()).toContain('Vườn rau trên sân thượng')
    const closed = await get('http://kiem-tra-may-chu.localhost:5186/', { headers: { 'Sec-Fetch-Mode': 'navigate' } })
    expect(closed.headers.get('Location')).toBe(`${HUB}/go/kiem-tra-may-chu?to=%2F`)
    expect((await get('http://khong-co.localhost:5186/')).status).toBe(404)
  })

  it('sends the sign-in to its own GitHub, in the API and in the SPA', async () => {
    const body = JSON.stringify({ provider: 'github', callbackURL: '/', errorCallbackURL: '/login' })
    const headers = { 'Content-Type': 'application/json', Origin: HUB }
    const started = await get(`${HUB}/api/auth/sign-in/social`, { method: 'POST', headers, body })
    const { url } = await started.json<{ url: string }>()
    expect(url.startsWith(`${HUB}/login/oauth/authorize?`)).toBe(true)
    expect(new URL((await get(url)).headers.get('Location') ?? '').pathname).toBe('/api/auth/callback/github')
    expect(await (await get(`${HUB}/assets/index.js`)).text()).toBe(`open("${HUB}/login/oauth/authorize")`)
  })

  it('answers the owner with the addresses of its own pages', async () => {
    const jar = new CookieJar()
    const visit = async (url: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
      const response = await get(url, { ...init, headers: { ...init.headers, Cookie: jar.header() } })
      jar.store(response)
      return response
    }
    const body = JSON.stringify({ provider: 'github', callbackURL: '/', errorCallbackURL: '/login' })
    const headers = { 'Content-Type': 'application/json', Origin: HUB }
    const started = await visit(`${HUB}/api/auth/sign-in/social`, { method: 'POST', headers, body })
    const authorized = await visit((await started.json<{ url: string }>()).url)
    await visit(authorized.headers.get('Location') ?? '')

    const access = await visit(`${HUB}/api/pages/vuon-rau/access`)
    expect(await access.json()).toMatchObject({ url: 'http://vuon-rau.localhost:5186/' })
  })

  it('never reaches the network', async () => {
    await expect(fetch('https://api.github.com/repos/octo/example')).rejects.toThrow('unexpected GET')
  })
})
