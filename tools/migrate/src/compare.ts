// Compares live pages with their local snapshots: visible text, failed requests, console errors, screenshots.
// Usage: npm run compare -w @docs-hub/migrate -- --pages pages.json --out <report folder>
// pages.json: [{ "name": "P1", "live": "https://…/", "dir": "…/pages/<slug>/site", "spa": false }]
// The report (screenshots + index.html) may show confidential content: keep it outside any repository.
// Opening a page must never change its server-side data (some pages sync on load), so both sides only send
// GET/HEAD requests outside /api, checked on every redirect hop. Everything else is blocked on every origin and
// listed, and so are WebSockets and workers (Playwright cannot block what runs inside a worker).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { type Browser, chromium, devices, type Request, type Route } from '@playwright/test'
import { isMain, resolveArgPath, resolveOutsideRepo } from './cli.ts'
import { isApiPath } from './extract.ts'
import { createStaticServer } from './serve.ts'

export interface PageSpec {
  name: string
  live: string
  dir: string
  spa?: boolean
}

interface SideResult {
  url: string
  textLength: number
  consoleErrors: string[]
  failedRequests: string[]
  /** Requests the page tried to send and the comparison blocked ("METHOD host/path", "WS host/path"). */
  blockedRequests: string[]
  screenshot: string
}

export interface ViewportResult {
  viewport: string
  textMatch: boolean
  live: SideResult
  local: SideResult
}

const { defaultBrowserType: _browser, ...iphone } = devices['iPhone 15']
const VIEWPORTS = [
  { name: 'mobile', options: iphone },
  { name: 'desktop', options: { viewport: { width: 1280, height: 800 } } },
] as const
/** Page names become screenshot file names and HTML: keep them plain. */
const PAGE_NAME = /^[A-Za-z0-9_-]{1,40}$/
/** Chromium gives up after 20 redirects; a longer chain is not walked, it fails. */
const MAX_REDIRECTS = 20
/** How much longer than usual a page may take until its requests are decided. A page that polls never gets there. */
const MAX_SETTLE_MS = 15_000
/** The statuses Chromium follows; any other 3xx is a final response. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Visible text normalised for comparison (whitespace collapsed). */
export const normalizeText = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * True for a request a capture must not send: any method but GET/HEAD (on every origin, since rewrites, other
 * aliases, redirects and cross-origin calls can reach the same store) and any API endpoint, on every host.
 */
export function isBlockedRequest(method: string, url: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return true
  try {
    return isApiPath(new URL(url).pathname)
  } catch {
    return false
  }
}

/** Validates the parsed pages.json. */
export function parsePageSpecs(value: unknown): PageSpec[] {
  const usage = 'pages.json: expected [{ "name": "P1", "live": "https://…/", "dir": "…", "spa": false }]'
  if (!Array.isArray(value)) throw new Error(usage)
  // Unique ignoring case: the names become file names, and P1 and p1 are one file on Windows and macOS.
  const names = new Set<string>()
  return value.map((item, i) => {
    const { name, live, dir, spa } = (item ?? {}) as Record<string, unknown>
    if (typeof name !== 'string' || !PAGE_NAME.test(name) || names.has(name.toLowerCase()))
      throw new Error(`pages.json[${i}]: name must be unique (ignoring case) and use only letters, digits, - and _`)
    if (typeof live !== 'string' || !/^https?:\/\//i.test(live))
      throw new Error(`pages.json[${i}]: live must be an http(s) URL`)
    if (typeof dir !== 'string' || dir === '') throw new Error(`pages.json[${i}]: dir is required`)
    if (spa !== undefined && typeof spa !== 'boolean') throw new Error(`pages.json[${i}]: spa must be true or false`)
    names.add(name.toLowerCase())
    return { name, live, dir, ...(spa === undefined ? {} : { spa }) }
  })
}

const hostAndPath = (url: string) => {
  const target = new URL(url)
  return `${target.host}${target.pathname}`
}

async function capture(browser: Browser, url: string, viewport: (typeof VIEWPORTS)[number], file: string) {
  const context = await browser.newContext({ ...viewport.options, serviceWorkers: 'block' })
  const consoleErrors: string[] = []
  const failedRequests: string[] = []
  const blockedRequests: string[] = []
  const origin = new URL(url).origin
  const block = (route: Route, method: string, target: string) => {
    blockedRequests.push(`${method} ${hostAndPath(target)}`)
    return route.abort('blockedbyclient')
  }
  // Installed before the first page opens. Routing every request also matters because Playwright answers CORS
  // preflights itself once any route exists: only an abort here keeps a cross-origin write from reaching a server.
  let undecided = 0
  const decide = async (route: Route, request: Request) => {
    const method = request.method()
    if (isBlockedRequest(method, request.url())) return block(route, method, request.url())
    // Playwright routes only the first URL of a redirect chain and lets the browser follow the later hops itself,
    // so walk the chain first (GET/HEAD only, each hop checked before it is requested) and block it if any hop
    // would be blocked. The browser then follows the same chain; its final target is fetched twice.
    try {
      const first = await route.fetch({ maxRedirects: 0 })
      let response = first
      let target = request.url()
      for (let hop = 0; ; hop++) {
        const location = REDIRECT_STATUSES.has(response.status()) ? response.headers().location : undefined
        if (!location) break
        if (hop === MAX_REDIRECTS) return route.abort()
        target = new URL(location, target).href
        if (isBlockedRequest(method, target)) return block(route, method, target)
        response = await context.request.fetch(target, { method, maxRedirects: 0 })
      }
      // route.fetch() returns the body decoded, so the headers that describe the encoded body no longer apply (the
      // Chromium of Playwright 1.65 ignores them on a fulfilled response, but they would be wrong).
      const headers = first.headers()
      delete headers['content-encoding']
      delete headers['content-length']
      return route.fulfill({ response: first, headers })
    } catch {
      return route.abort()
    }
  }
  await context.route('**/*', async (route, request) => {
    undecided++
    try {
      await decide(route, request)
    } finally {
      undecided--
    }
  })
  // A routed WebSocket that never calls connectToServer() does not reach the server.
  await context.routeWebSocket(
    () => true,
    (ws) => {
      blockedRequests.push(`WS ${hostAndPath(ws.url())}`)
      return ws.close()
    },
  )
  // Workers escape both routes: Playwright never routes a SharedWorker's requests, and its WebSocket mock only
  // patches pages, so a WebSocket opened inside any worker would reach the server. Pages may not start workers;
  // the constructor throws (in both captures alike) and the attempt is listed.
  await context.exposeBinding('__compareBlocked', (_source, entry: string) => {
    blockedRequests.push(entry)
  })
  await context.addInitScript(() => {
    for (const name of ['Worker', 'SharedWorker']) {
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value: function blockedWorker(script: string | URL) {
          const report = (window as unknown as { __compareBlocked(entry: string): void }).__compareBlocked
          report(`${name.toUpperCase()} ${String(script).slice(0, 200)}`)
          throw new DOMException(`${name} blocked while comparing`, 'SecurityError')
        },
      })
    }
  })
  const page = await context.newPage()
  page.on('console', (msg) => {
    // Blocked requests log ERR_BLOCKED_BY_CLIENT; they are counted in blockedRequests instead.
    if (msg.type() === 'error' && !msg.text().includes('ERR_BLOCKED_BY_CLIENT'))
      consoleErrors.push(msg.text().slice(0, 300))
  })
  page.on('requestfailed', (req) => {
    if (req.failure()?.errorText.includes('ERR_BLOCKED_BY_CLIENT')) return // listed in blockedRequests
    if (new URL(req.url()).origin === origin) failedRequests.push(new URL(req.url()).pathname)
  })
  page.on('response', (res) => {
    if (res.status() >= 400 && new URL(res.url()).origin === origin)
      failedRequests.push(`${new URL(res.url()).pathname} (${res.status()})`)
  })
  let text: string
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60_000 })
    await page.waitForTimeout(1500)
    // On a busy computer a redirect chain can take longer, and its failure would be missing from the report.
    for (let waited = 0; undecided > 0 && waited < MAX_SETTLE_MS; waited += 100) await page.waitForTimeout(100)
    // biome-ignore lint/performance/useDomNodeTextContent: compare what users see; textContent includes hidden text and scripts
    text = normalizeText(await page.evaluate(() => document.body?.innerText ?? ''))
    await page.screenshot({ path: file })
  } finally {
    // Also on errors (a failed or blocked navigation): the page must not keep running in the shared browser.
    // Closing a context does not run unload handlers (pagehide, sendBeacon, keepalive fetch; checked with Playwright
    // 1.65). Going offline first keeps anything they might send from leaving if that ever changes.
    await context.setOffline(true)
    await context.close()
  }
  return {
    text,
    result: {
      url,
      textLength: text.length,
      consoleErrors,
      failedRequests,
      blockedRequests,
      screenshot: path.basename(file),
    },
  }
}

export async function comparePage(browser: Browser, spec: PageSpec, outDir: string): Promise<ViewportResult[]> {
  if (!PAGE_NAME.test(spec.name)) throw new Error('invalid page name')
  const server = createStaticServer(spec.dir, { spa: spec.spa ?? false })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  try {
    const results: ViewportResult[] = []
    for (const viewport of VIEWPORTS) {
      const live = await capture(
        browser,
        spec.live,
        viewport,
        path.join(outDir, `${spec.name}-${viewport.name}-live.png`),
      )
      const mine = await capture(browser, local, viewport, path.join(outDir, `${spec.name}-${viewport.name}-local.png`))
      results.push({
        viewport: viewport.name,
        textMatch: live.text === mine.text,
        live: live.result,
        local: mine.result,
      })
    }
    return results
  } finally {
    server.close()
  }
}

function reportHtml(all: { spec: PageSpec; results: ViewportResult[] }[]): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  const rows = all
    .map(({ spec, results }) =>
      results
        .map(
          (r) => `<section><h2>${esc(spec.name)} · ${r.viewport} · ${r.textMatch ? '✓ chữ khớp' : '✗ chữ khác'}</h2>
<p>Bản sao lưu: ${r.local.failedRequests.length} request lỗi, ${r.local.consoleErrors.length} lỗi console
(bản đang chạy: ${r.live.failedRequests.length} / ${r.live.consoleErrors.length}).
Request bị chặn để không đụng dữ liệu phía server: ${r.local.blockedRequests.length} ở bản sao lưu, ${r.live.blockedRequests.length} ở bản đang chạy.</p>
${r.local.failedRequests.length ? `<pre>${esc(r.local.failedRequests.join('\n'))}</pre>` : ''}
<div class="pair"><figure><img src="${esc(r.live.screenshot)}"><figcaption>Đang chạy</figcaption></figure>
<figure><img src="${esc(r.local.screenshot)}"><figcaption>Bản sao lưu</figcaption></figure></div></section>`,
        )
        .join('\n'),
    )
    .join('\n')
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><title>So sánh bản sao lưu</title>
<style>body{font:14px system-ui;margin:24px}.pair{display:flex;gap:16px;align-items:flex-start}
figure{margin:0;flex:1}img{max-width:100%;border:1px solid #ccc}section{margin-bottom:40px}</style>
<h1>So sánh bản đang chạy và bản sao lưu</h1>${rows}</html>`
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { pages: { type: 'string' }, out: { type: 'string' } } })
  if (!values.pages || !values.out) {
    console.error('usage: compare --pages <pages.json> --out <report folder>')
    process.exit(2)
  }
  const pagesFile = resolveArgPath(values.pages)
  const outDir = resolveOutsideRepo(values.out)
  let specs: PageSpec[]
  try {
    specs = parsePageSpecs(JSON.parse(readFileSync(pagesFile, 'utf8'))).map((s) => ({
      ...s,
      dir: path.resolve(path.dirname(pagesFile), s.dir),
    }))
  } catch (err) {
    console.error((err as Error).message)
    process.exit(2)
  }
  mkdirSync(outDir, { recursive: true })
  const browser = await chromium.launch()
  const all: { spec: PageSpec; results: ViewportResult[] }[] = []
  try {
    for (const spec of specs) {
      try {
        const results = await comparePage(browser, spec, outDir)
        all.push({ spec, results })
        for (const r of results) {
          console.log(
            `${spec.name} ${r.viewport}: text ${r.textMatch ? 'match' : 'DIFFERS'}, local failed requests ${r.local.failedRequests.length}` +
              `, console errors local/live ${r.local.consoleErrors.length}/${r.live.consoleErrors.length}` +
              `, blocked requests local/live ${r.local.blockedRequests.length}/${r.live.blockedRequests.length}`,
          )
        }
      } catch (err) {
        // Keep going: one unreachable page must not lose the report for the others.
        console.log(`${spec.name}: FAILED (${(err as Error).message.split('\n')[0]})`)
      }
    }
  } finally {
    await browser.close()
  }
  writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(all, null, 2)}\n`)
  writeFileSync(path.join(outDir, 'index.html'), reportHtml(all))
  console.log(`report: ${path.join(outDir, 'index.html')}`)
}
