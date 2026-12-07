// Compares live pages with their local snapshots: visible text, failed requests, console errors, screenshots.
// Usage: npm run compare -w @docs-hub/migrate -- --pages pages.json --out <report folder>
// pages.json: [{ "name": "P1", "live": "https://…/", "dir": "…/pages/<slug>/site", "spa": false }]
// The report (screenshots + index.html) may show confidential content: keep it outside any repository.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { type Browser, chromium, devices } from '@playwright/test'
import { isMain, resolveArgPath } from './cli.ts'
import { createStaticServer } from './serve.ts'

interface PageSpec {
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

/** Visible text normalised for comparison (whitespace collapsed). */
export const normalizeText = (text: string) => text.replace(/\s+/g, ' ').trim()

async function capture(browser: Browser, url: string, viewport: (typeof VIEWPORTS)[number], file: string) {
  const context = await browser.newContext({ ...viewport.options, serviceWorkers: 'block' })
  const page = await context.newPage()
  const consoleErrors: string[] = []
  const failedRequests: string[] = []
  const origin = new URL(url).origin
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300))
  })
  page.on('requestfailed', (req) => {
    if (req.url().startsWith(origin)) failedRequests.push(new URL(req.url()).pathname)
  })
  page.on('response', (res) => {
    if (res.status() >= 400 && res.url().startsWith(origin))
      failedRequests.push(`${new URL(res.url()).pathname} (${res.status()})`)
  })
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 })
  await page.waitForTimeout(1500)
  // biome-ignore lint/performance/useDomNodeTextContent: compare what users see; textContent includes hidden text and scripts
  const text = normalizeText(await page.evaluate(() => document.body?.innerText ?? ''))
  await page.screenshot({ path: file })
  await context.close()
  return {
    text,
    result: { url, textLength: text.length, consoleErrors, failedRequests, screenshot: path.basename(file) },
  }
}

export async function comparePage(browser: Browser, spec: PageSpec, outDir: string): Promise<ViewportResult[]> {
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
(bản đang chạy: ${r.live.failedRequests.length} / ${r.live.consoleErrors.length}).</p>
${r.local.failedRequests.length ? `<pre>${esc(r.local.failedRequests.join('\n'))}</pre>` : ''}
<div class="pair"><figure><img src="${r.live.screenshot}"><figcaption>Đang chạy</figcaption></figure>
<figure><img src="${r.local.screenshot}"><figcaption>Bản sao lưu</figcaption></figure></div></section>`,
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
  const outDir = resolveArgPath(values.out)
  mkdirSync(outDir, { recursive: true })
  const specs = (JSON.parse(readFileSync(pagesFile, 'utf8')) as PageSpec[]).map((s) => ({
    ...s,
    dir: path.resolve(path.dirname(pagesFile), s.dir),
  }))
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
              `, console errors local/live ${r.local.consoleErrors.length}/${r.live.consoleErrors.length}`,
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
