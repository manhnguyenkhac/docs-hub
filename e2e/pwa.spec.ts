import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

// The installable hub (T2.8) against a production build: manifest, static-file headers, service worker and the saved
// catalog. The API is mocked; page.route sees those calls because the service worker leaves /api/* alone.

const ENTRY = {
  slug: 'cai-dat',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: null,
  status: 'active',
  summary: null,
  tags: [],
  appliesTo: null,
  verifiedAt: null,
  searchText: 'cai dat may chu',
  visibility: 'private',
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
}
const OLD = 'a0'.repeat(20)
const NEW = 'b0'.repeat(20)
const UNAUTHORIZED = { status: 401, json: { error: { code: 'unauthorized', message: 'Sign-in required' } } }
const SAVED_NOTICE =
  /^Không kết nối được hub\. Đang xem bản đã lưu lúc \d{2}:\d{2} \d{2}\/\d{2}\/\d{4}; mở trang cần có mạng\.$/

/** The hub API as the owner meets it; `online` also cuts the browser's network, service worker included. */
async function openHub(page: Page, context: BrowserContext) {
  const hub = { online: true, signedIn: true, title: ENTRY.title }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (!hub.online) return route.abort('internetdisconnected')
    if (path === '/api/auth/sign-out') {
      hub.signedIn = false
      return route.fulfill({ json: { success: true } })
    }
    if (!hub.signedIn) return route.fulfill(UNAUTHORIZED)
    if (path === '/api/me') return route.fulfill({ json: { name: 'Chủ sở hữu', image: null } })
    if (path === '/api/pages') return route.fulfill({ json: { pages: [{ ...ENTRY, title: hub.title }] } })
    return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'Not found' } } })
  })
  return Object.assign(hub, {
    async setOnline(online: boolean) {
      hub.online = online
      await context.setOffline(!online)
    },
  })
}

/** The one message of the catalog; an alert without text only waits for the next one. */
const catalogAlert = (page: Page) =>
  page.getByRole('region', { name: 'Danh mục' }).getByRole('alert').filter({ hasText: /\S/ })

const controlled = (page: Page) => page.evaluate(() => navigator.serviceWorker.controller !== null)

/** Waits until the service worker has stored the shell and controls the page. */
async function waitForServiceWorker(page: Page) {
  await expect.poll(() => controlled(page)).toBe(true)
}

/** Paths of everything in Cache Storage, per cache. */
const cachedPaths = (page: Page) =>
  page.evaluate(async () => {
    const found: Record<string, string[]> = {}
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys()
      found[name] = requests.map(({ url }) => url.slice(location.origin.length))
    }
    return found
  })
const savedCatalog = async (page: Page) => (await cachedPaths(page))['docs-hub-catalog'] ?? []
const shellCaches = async (page: Page) =>
  Object.keys(await cachedPaths(page)).filter((name) => name.startsWith('docs-hub-shell-'))

test('static files refuse framing and sniffing, on every route of the app', async ({ request }) => {
  for (const path of ['/', '/login', '/pages/cai-dat', '/sw.js', '/manifest.webmanifest']) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(200)
    expect(response.headers(), path).toMatchObject({
      'x-frame-options': 'DENY',
      'content-security-policy':
        "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    })
  }
})

test('the script policy lets the app and its web workers run, and nothing a page brings along', async ({ page }) => {
  const files = { [OLD]: '<h1>Bản cũ</h1>\n', [NEW]: '<h1>Bản mới</h1><img src=x onerror="window.ran = true">\n' }
  const blobSha = (commit: string) => commit.replaceAll('0', '1')
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const commit = /\/versions\/([0-9a-f]{40})\/files$/.exec(path)?.[1]
    if (path === '/api/me') return route.fulfill({ json: { name: 'Chủ sở hữu', image: null } })
    if (path === '/api/pages') return route.fulfill({ json: { pages: [ENTRY] } })
    if (path.endsWith('/versions')) {
      const versions = Object.keys(files)
        .reverse()
        .map((sha, index) => ({
          commit: sha,
          message: `Bản ${index}`,
          createdAt: ENTRY.updatedAt,
          source: 'push',
          deployStatus: 'live',
          current: index === 0,
        }))
      return route.fulfill({ json: { versions, nextPage: null } })
    }
    if (commit) {
      const tree = [{ path: 'site/index.html', type: 'blob', sha: blobSha(commit), size: 40 }]
      return route.fulfill({ json: { sha: commit, truncated: false, tree } })
    }
    const content = Object.entries(files).find(([sha]) => path === `/api/blobs/${blobSha(sha)}`)?.[1]
    return route.fulfill({ body: content, headers: { 'Content-Type': 'application/octet-stream' } })
  })
  await page.goto(`/pages/cai-dat/compare?from=${OLD}&to=${NEW}`)

  // The comparison runs in a web worker.
  await page.getByRole('button', { name: /index\.html/ }).click()
  await expect(page.getByText('Bản mới').first()).toBeVisible()
  const inline = await page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'window.ran = true'
    document.body.append(script)
    return 'ran' in window
  })
  expect(inline).toBe(false)
})

test('the manifest describes the app in Vietnamese and its icons have the sizes it says', async ({ page }) => {
  await page.goto('/login')
  const href = await page.locator('link[rel="manifest"]').getAttribute('href')
  const response = await page.request.get(href ?? '')
  expect(response.headers()['content-type']).toContain('application/manifest+json')
  const manifest = await response.json()
  expect(manifest).toMatchObject({ lang: 'vi', short_name: 'docs-hub', start_url: '/', display: 'standalone' })
  expect(manifest.name).toContain('Trang và tài liệu')
  expect(manifest.icons.some((icon: { purpose?: string }) => icon.purpose === 'maskable')).toBe(true)

  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  for (const { src, sizes } of [...manifest.icons, { src: touchIcon, sizes: '180x180' }]) {
    const size = await page.evaluate(async (url) => {
      const answer = await fetch(url)
      const { width, height } = await createImageBitmap(await answer.blob())
      return `${answer.headers.get('content-type')} ${width}x${height}`
    }, src)
    expect(size).toBe(`image/png ${sizes}`)
  }
})

test('offline, the hub opens with the saved catalog and says so; online again it is fresh', async ({
  page,
  context,
}) => {
  const hub = await openHub(page, context)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
  await expect(page.getByText('Đang xem bản đã lưu')).toHaveCount(0)
  await waitForServiceWorker(page)
  await expect.poll(() => savedCatalog(page)).toEqual(['/api/pages'])

  await hub.setOnline(false)
  await page.goto('/?q=cai+dat')
  await expect(page.getByText(SAVED_NOTICE)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Đăng xuất' })).toBeVisible()
  await expect(page).toHaveURL(/\/\?q=/)

  hub.title = 'Cài đặt máy chủ (bản mới)'
  await hub.setOnline(true)
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ (bản mới)', exact: true })).toBeVisible()
  await expect(page.getByText('Đang xem bản đã lưu')).toHaveCount(0)
})

test('going offline while the hub is open keeps the list, marked as saved', async ({ page, context }) => {
  const hub = await openHub(page, context)
  await page.goto('/')
  await waitForServiceWorker(page)
  await expect.poll(() => savedCatalog(page)).toEqual(['/api/pages'])
  await hub.setOnline(false)
  await page.getByRole('link', { name: 'Cài đặt', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cài đặt' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Cài đặt' })).toBeVisible()
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByText(SAVED_NOTICE)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
})

test('offline without a saved catalog says there is no network instead of asking to sign in', async ({
  page,
  context,
}) => {
  const hub = await openHub(page, context)
  hub.signedIn = false
  await page.goto('/login')
  await waitForServiceWorker(page)
  await hub.setOnline(false)
  await page.goto('/')
  await expect(catalogAlert(page)).toHaveText('Không có kết nối mạng. Kiểm tra mạng rồi thử lại.')
  await expect(page).toHaveURL(/\/$/)
})

test('signing out deletes the saved catalog', async ({ page, context }) => {
  const hub = await openHub(page, context)
  await page.goto('/')
  await waitForServiceWorker(page)
  await expect.poll(() => savedCatalog(page)).toEqual(['/api/pages'])

  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(await savedCatalog(page)).toEqual([])

  await hub.setOnline(false)
  await page.goto('/')
  await expect(catalogAlert(page)).toBeVisible()
  await expect(page.getByText('Cài đặt máy chủ')).toHaveCount(0)
})

test('a sign-out without a network deletes it too, and says that nothing was sent', async ({ page, context }) => {
  const hub = await openHub(page, context)
  await page.goto('/')
  await expect.poll(() => savedCatalog(page)).toEqual(['/api/pages'])

  await hub.setOnline(false)
  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'chưa gửi gì' })).toHaveText(
    'Không có kết nối mạng, chưa gửi gì nên chưa đăng xuất được. Kiểm tra mạng rồi thử lại.',
  )
  expect(await savedCatalog(page)).toEqual([])
})

test('a catalog that arrives after the sign-out is not saved', async ({ page, context }) => {
  await openHub(page, context)
  let answer = () => {}
  const signedOut = new Promise<void>((resolve) => {
    answer = resolve
  })
  await page.route('**/api/pages', async (route) => {
    await signedOut
    await route.fulfill({ json: { pages: [ENTRY] } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await expect(page).toHaveURL(/\/login$/)

  const late = page.waitForResponse('**/api/pages')
  answer()
  await (await late).finished()
  // Give the app the time it needs to save an answer (the tests above wait for the same write).
  await page.evaluate(async () => {
    const probe = await caches.open('probe')
    for (let i = 0; i < 20; i++) await probe.put('/probe', new Response(String(i)))
    await caches.delete('probe')
  })
  expect(await savedCatalog(page)).toEqual([])
})

test('a 401 deletes the saved catalog: an ended session leaves nothing to read offline', async ({ page, context }) => {
  const hub = await openHub(page, context)
  await page.goto('/')
  await expect.poll(() => savedCatalog(page)).toEqual(['/api/pages'])

  hub.signedIn = false
  await page.reload()
  await expect(page).toHaveURL(/\/login$/)
  expect(await savedCatalog(page)).toEqual([])
})

test('keeps only the body of the catalog, and no other answer of the Worker', async ({ page, context }) => {
  await openHub(page, context)
  await page.goto('/')
  await waitForServiceWorker(page)
  await expect.poll(() => savedCatalog(page)).toEqual(['/api/pages'])
  // Controlled by the service worker from the first request on, and through other API calls.
  await page.goto('/pages/cai-dat')
  await expect(page.getByRole('heading', { level: 1, name: 'Cài đặt máy chủ' })).toBeVisible()
  await page.evaluate(() =>
    Promise.all(['/api/pages?type=note', '/api/health', '/go/cai-dat'].map((url) => fetch(url))),
  )

  const paths = Object.values(await cachedPaths(page)).flat()
  expect(paths.filter((path) => /^\/(api|go)/.test(path))).toEqual(['/api/pages'])
  const headers = await page.evaluate(async () => [...((await caches.match('/api/pages'))?.headers.keys() ?? [])])
  expect(headers.sort()).toEqual(['content-type', 'x-saved-at'])
})

test('leaves /go/* and /api/* page loads to the network', async ({ page, context }) => {
  const hub = await openHub(page, context)
  await page.goto('/')
  await waitForServiceWorker(page)
  await hub.setOnline(false)
  for (const path of ['/go/cai-dat', '/api/auth/callback/github?code=x&state=y']) {
    await expect(page.goto(path)).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/)
  }
})

test.describe('a new deploy', () => {
  // Playwright cannot route the request of a service worker update, so these tests open the hub through a proxy of
  // their own that swaps /sw.js for the script of another build.
  let server: Server
  let origin: string
  let buildScript: (script: string) => string
  const REVISION = /("revision":")[^"]+(","url":"index\.html")/

  test.beforeEach(async ({ baseURL }) => {
    buildScript = (script) => script
    server = createServer(async (request, response) => {
      const answer = await fetch(`${baseURL}${request.url}`)
      const body = Buffer.from(await answer.arrayBuffer())
      response.writeHead(answer.status, { 'Content-Type': answer.headers.get('content-type') ?? 'text/plain' })
      response.end(request.url === '/sw.js' ? buildScript(body.toString()) : body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://localhost:${(server.address() as AddressInfo).port}`
  })
  test.afterEach(() => {
    server.closeAllConnections()
    server.close()
  })

  test('takes over at the next page load and drops the old shell', async ({ page, context }) => {
    await openHub(page, context)
    await page.goto(origin)
    await waitForServiceWorker(page)
    expect(await shellCaches(page)).toHaveLength(1)

    buildScript = (script) => script.replace(REVISION, '$1new-build$2')
    await page.reload()

    // The new version stores every file of the shell before it takes over.
    await expect.poll(() => shellCaches(page), { timeout: 20_000 }).toEqual(['docs-hub-shell-new-build'])
    await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
  })

  test('with a missing file is refused, and the working version stays', async ({ page, context }) => {
    const hub = await openHub(page, context)
    await page.goto(origin)
    await waitForServiceWorker(page)
    const [working] = await shellCaches(page)

    // The server answers a missing asset with index.html and status 200.
    buildScript = (script) =>
      script.replace(REVISION, '$1broken$2').replace('"url":"favicon.svg"', '"url":"assets/x.js"')
    const refused = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      const worker = (await registration.update()).installing
      if (!worker) return 'no new version'
      return new Promise((resolve) => worker.addEventListener('statechange', () => resolve(worker.state)))
    })
    expect(refused).toBe('redundant')

    await hub.setOnline(false)
    await page.reload()
    await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
    expect(await shellCaches(page)).toContain(working)
  })
})
