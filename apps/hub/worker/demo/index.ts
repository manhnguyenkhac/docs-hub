// LOCAL DEMO ONLY (`npm run demo`, e2e/fullstack.spec.ts): never deployed, never imported by worker/index.ts. One
// Worker plays everything on one port: the real hub on `localhost`, every page behind the real gate on
// `<slug>.localhost`, and a fake GitHub that also does the work of the deploy workflow. The content repo lives in the
// memory of this process and the demo starts from its sample pages every time.
import { createDb } from '@docs-hub/db'
import { isValidSlug } from '@docs-hub/shared'
import { getAuthState } from '../auth/index.ts'
import { createApp } from '../index.ts'
import { noticePage } from '../lib/notice-page.ts'
import { createFakeContentRepo } from '../test/fake-content-repo.ts'
import { createFakeGitHubOAuth } from '../test/fake-github-oauth.ts'
import { createDeploys } from './deploys.ts'
import { clearContent, createClock, seedSamples } from './seed.ts'
import { hubSettings, OAUTH_CLIENT, OWNER, PAGES_HOST } from './settings.ts'

export interface DemoEnv {
  DB: D1Database
  ASSETS: Fetcher
  DEPLOY_DELAY_MS: string
}

/** The SPA opens no other address of GitHub (GITHUB_AUTHORIZE_URL in src/lib/api.ts). */
const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize'
const AUTHORIZE_PATH = '/login/oauth/authorize'
/** The same paths as `assets.run_worker_first` in the hub's wrangler.jsonc. */
const HUB_WORKER_PATHS = /^\/(api|go)(\/|$)/
/** The access of a page answers with the address of that page. */
const ACCESS_PATHS = /^\/api\/pages\/[^/]+\/(access|links|take-down|put-back)(\/|$)/
const PAGE_ORIGIN = new RegExp(`https://([a-z0-9-]+)\\.${PAGES_HOST.replaceAll('.', '\\.')}`, 'g')

interface Demo {
  hub(request: Request, ctx: ExecutionContext): Promise<Response>
  page(slug: string, request: Request, ctx: ExecutionContext): Promise<Response>
}

async function startDemo(env: DemoEnv, origin: string): Promise<Demo> {
  const { port } = new URL(origin)
  const hubEnv = { DB: env.DB, ...hubSettings(origin) } as Env
  const clock = createClock()
  const content = createFakeContentRepo({ owner: 'demo', name: 'docs-hub-content' }, { commitTime: () => clock.now() })
  const github = createFakeGitHubOAuth(OAUTH_CLIENT)
  // The sign-in is the only code that uses the global fetch. The fake throws on every address it does not know, so
  // nothing in this process can reach the network.
  globalThis.fetch = github.fetch as typeof fetch

  const deps = { now: () => clock.now() }
  const app = createApp(
    getAuthState,
    { ...deps, contentRepo: () => content.repo },
    { ...deps, pageRepo: () => content.pageRepo },
  )
  const callHub = async (request: Request) => app.fetch(request, hubEnv)
  const db = createDb(env.DB)
  await clearContent(db)
  const deploys = await createDeploys({ db, content, callHub, origin, delayMs: Number(env.DEPLOY_DELAY_MS) })
  await seedSamples({ db, content, clock, onPush: deploys.deployNow })

  /** Production addresses in an answer of the hub, as they are in the demo. */
  const localAddresses = (text: string) =>
    text.replaceAll(GITHUB_AUTHORIZE_URL, origin + AUTHORIZE_PATH).replace(PAGE_ORIGIN, `http://$1.localhost:${port}`)

  async function localise(request: Request, response: Response): Promise<Response> {
    const headers = new Headers(response.headers)
    const location = headers.get('Location')
    if (location !== null) headers.set('Location', localAddresses(location))
    // The other answers with an address, the sign-in, are to a POST.
    const hasAddress = request.method === 'POST' || ACCESS_PATHS.test(new URL(request.url).pathname)
    const isJson = headers.get('Content-Type')?.startsWith('application/json') ?? false
    if (!hasAddress || !isJson) return new Response(response.body, { status: response.status, headers })
    headers.delete('Content-Length')
    return new Response(localAddresses(await response.text()), { status: response.status, headers })
  }

  /** GitHub's "Authorize" screen: the owner always says yes. */
  function authorize(url: URL): Response {
    const back = URL.parse(url.searchParams.get('redirect_uri') ?? '')
    if (back?.origin !== origin) return new Response('redirect_uri is not this demo', { status: 400 })
    back.searchParams.set('code', github.issueCode(OWNER))
    back.searchParams.set('state', url.searchParams.get('state') ?? '')
    return new Response(null, { status: 302, headers: { Location: back.href, 'Cache-Control': 'no-store' } })
  }

  async function spaFile(request: Request): Promise<Response> {
    const response = await env.ASSETS.fetch(request)
    if (!new URL(request.url).pathname.endsWith('.js') || response.body === null) return response
    // The built SPA refuses to send the owner anywhere but to GitHub, so it has to know the demo's GitHub.
    const headers = new Headers(response.headers)
    headers.delete('Content-Length')
    return new Response(localAddresses(await response.text()), { status: response.status, headers })
  }

  return {
    async hub(request, ctx) {
      const url = new URL(request.url)
      if (url.pathname === AUTHORIZE_PATH) return authorize(url)
      if (!HUB_WORKER_PATHS.test(url.pathname)) return spaFile(request)
      const response = await app.fetch(request, hubEnv, ctx)
      const deploying = deploys.deployPushes()
      if (deploying) ctx.waitUntil(deploying)
      return localise(request, response)
    },
    async page(slug, request, ctx) {
      const answer = await deploys.openPage(slug, request, ctx)
      if (answer) return answer
      // On Cloudflare the address of a page that was never deployed does not exist either.
      const text = 'Không có trang nào ở địa chỉ này, hoặc trang mới đăng đang được deploy. Thử lại sau vài giây.'
      return new Response(noticePage('Chưa có trang ở đây', text).replace('href="/"', `href="${origin}/"`), {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    },
  }
}

/** null for the hub, the slug for a page, undefined for a host that is not this computer. */
function slugOf(hostname: string): string | null | undefined {
  if (hostname === 'localhost') return null
  const slug = /^([a-z0-9-]+)\.localhost$/.exec(hostname)?.[1]
  return slug !== undefined && isValidSlug(slug) ? slug : undefined
}

// One demo per process. A reload of the Worker (its code changed) starts again from the sample pages.
let demo: Promise<Demo> | undefined

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const slug = slugOf(url.hostname)
    if (slug === undefined) return new Response('The docs-hub demo only answers on localhost.\n', { status: 403 })
    if (!demo) {
      demo = startDemo(env, `http://localhost:${url.port}`)
      demo.catch(() => {
        demo = undefined
      })
      // The other first requests wait for it too: it must not stop when this visitor leaves.
      ctx.waitUntil(demo)
    }
    const { hub, page } = await demo
    return slug === null ? hub(request, ctx) : page(slug, request, ctx)
  },
} satisfies ExportedHandler<DemoEnv>
