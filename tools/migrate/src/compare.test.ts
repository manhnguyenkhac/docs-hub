import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { type Browser, chromium } from '@playwright/test'
import { describe, expect, it } from 'vitest'
import { comparePage, isBlockedRequest, normalizeText, parsePageSpecs } from './compare.ts'
import { isApiPath } from './extract.ts'

describe('normalizeText', () => {
  it('collapses whitespace so layout-only differences do not count', () => {
    expect(normalizeText('  Bước 1\n\n  Cài đặt\tmáy chủ  ')).toBe('Bước 1 Cài đặt máy chủ')
  })

  it('keeps real text differences', () => {
    expect(normalizeText('Đã đồng bộ')).not.toBe(normalizeText('Lỗi đồng bộ'))
  })
})

describe('isBlockedRequest', () => {
  it('blocks every method that can write, on any origin and path', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
      expect(isBlockedRequest(method, 'https://other.example.test/sync')).toBe(true)
  })

  it('blocks API endpoints on any origin, however the path is spelled', () => {
    expect(isBlockedRequest('GET', 'https://page.example.test/api/sync')).toBe(true)
    expect(isBlockedRequest('GET', 'https://alias.example.test/api/state?code=1')).toBe(true)
    expect(isBlockedRequest('HEAD', 'https://page.example.test/API')).toBe(true)
    expect(isBlockedRequest('GET', 'https://page.example.test//api/x')).toBe(true)
    expect(isBlockedRequest('GET', 'https://page.example.test/%61pi/x')).toBe(true)
  })

  it('lets ordinary reads through', () => {
    expect(isBlockedRequest('GET', 'https://page.example.test/')).toBe(false)
    expect(isBlockedRequest('GET', 'https://page.example.test/apis.html')).toBe(false)
    expect(isBlockedRequest('HEAD', 'https://cdn.example.test/lib.js')).toBe(false)
    expect(isBlockedRequest('GET', 'not a url')).toBe(false)
  })
})

describe('parsePageSpecs', () => {
  it('accepts the documented pages.json format', () => {
    expect(
      parsePageSpecs([
        { name: 'P1', live: 'https://one.example.test/', dir: 'pages/one/site' },
        { name: 'P2_b', live: 'http://two.example.test/', dir: 'pages/two/site', spa: true },
      ]),
    ).toEqual([
      { name: 'P1', live: 'https://one.example.test/', dir: 'pages/one/site' },
      { name: 'P2_b', live: 'http://two.example.test/', dir: 'pages/two/site', spa: true },
    ])
  })

  it.each([
    ['not a list', { name: 'P1' }],
    ['a name that leaves the report folder', [{ name: '../../repo/P1', live: 'https://x.example.test/', dir: 'a' }]],
    ['a name that breaks the report HTML', [{ name: 'P1"><x', live: 'https://x.example.test/', dir: 'a' }]],
    [
      'duplicate names',
      [
        { name: 'P1', live: 'https://x.example.test/', dir: 'a' },
        { name: 'P1', live: 'https://y.example.test/', dir: 'b' },
      ],
    ],
    [
      'names that differ only in case (one screenshot file on Windows and macOS)',
      [
        { name: 'P1', live: 'https://x.example.test/', dir: 'a' },
        { name: 'p1', live: 'https://y.example.test/', dir: 'b' },
      ],
    ],
    ['a live URL that is not http(s)', [{ name: 'P1', live: 'file:///c:/x', dir: 'a' }]],
    ['a missing dir', [{ name: 'P1', live: 'https://x.example.test/' }]],
    ['a spa flag that is not a boolean', [{ name: 'P1', live: 'https://x.example.test/', dir: 'a', spa: 'yes' }]],
  ])('rejects %s', (_label, value) => {
    expect(() => parsePageSpecs(value)).toThrow(/pages\.json/)
  })

  it('is enforced again by comparePage before any file name is built', async () => {
    const spec = { name: '../outside', live: 'https://x.example.test/', dir: '.' }
    await expect(comparePage({} as Browser, spec, '.')).rejects.toThrow('invalid page name')
  })
})

// Opens real pages in Chromium against loopback servers only. Skipped where the Playwright browser is not installed.
describe.runIf(existsSync(chromium.executablePath()))('comparePage', () => {
  it('lets no request write to a server or reach an API, on any origin, while comparing', {
    timeout: 90_000,
  }, async () => {
    // Stand-in for an old host: a store behind /api, a rewrite (/sync), redirects into it (one hop, two hops, an image),
    // an ordinary redirect, a redirect loop, a gzip-compressed page and no CORS support at all (a preflight that
    // reaches it is refused). Records every request except the page itself.
    const seen: string[] = []
    let liveHtml = ''
    const redirects: Record<string, string> = {
      '/save': '/api/state',
      '/img': '/api/pixel',
      '/chain1': '/chain2',
      '/chain2': '/api/chain',
      '/old': '/ok.txt',
      '/loop': '/loop',
    }
    const host = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/page')
        return res
          .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' })
          .end(gzipSync(liveHtml))
      seen.push(`${req.method} ${req.url}`)
      if (req.method === 'OPTIONS') return res.writeHead(405).end()
      const location = redirects[req.url ?? '']
      // Slow hops: the loop is given up long after the page has loaded, as on a busy computer.
      if (location === '/loop') return setTimeout(() => res.writeHead(302, { location }).end(), 100)
      if (location) return res.writeHead(req.url === '/save' ? 307 : 302, { location }).end()
      return res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
    })
    host.on('upgrade', (req, socket) => {
      seen.push(`UPGRADE ${req.url}`)
      socket.destroy()
    })
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
    const port = (host.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`
    // What pages that sync on load do: JSON POSTs (relative, through a rewrite, a redirect, another alias of the
    // host), an encoded API read, reads and an image that redirect into the API, a beacon and a keepalive POST, a form
    // posted into a hidden frame, a WebSocket in the page and in a worker, a shared worker that posts, and a beacon on
    // pagehide; plus ordinary reads (one through a redirect) that must still work, and a redirect loop that must end.
    const syncScript = (base: string) => `<script>
const post = (url) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"items":[]}' }).catch(() => {})
post('${base}/api/state'); post('${base}/sync'); post('${base}/save'); post('http://localhost:${port}/api/state')
fetch('${base}/%61pi/state').catch(() => {})
fetch('${base}/save').catch(() => {})
fetch('${base}/chain1').catch(() => {})
fetch('${base}/loop').catch(() => {})
new Image().src = '${base}/img'
fetch('${origin}/ok.txt', { mode: 'no-cors' }).catch(() => {})
fetch('${origin}/old', { mode: 'no-cors' }).catch(() => {})
navigator.sendBeacon('${base}/beacon-now', 'x')
fetch('${base}/keep', { method: 'POST', keepalive: true, body: 'x' }).catch(() => {})
const frame = Object.assign(document.createElement('iframe'), { name: 'sink', hidden: true })
const form = Object.assign(document.createElement('form'), { method: 'post', action: '${base}/api/form', target: 'sink' })
document.body.append(frame, form)
form.submit()
try { new WebSocket('ws://127.0.0.1:${port}/ws') } catch {}
const blobUrl = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
try { new Worker(blobUrl("new WebSocket('ws://127.0.0.1:${port}/ws-worker')")) } catch {}
try { new SharedWorker(blobUrl("fetch('${origin}/api/shared', { method: 'POST' })")) } catch {}
addEventListener('pagehide', () => navigator.sendBeacon('${base}/beacon', 'x'))
</script>`
    liveHtml = `<!doctype html><html lang="vi"><meta charset="utf-8"><title>t</title><p>Trang thử</p>${syncScript('')}`
    const dir = mkdtempSync(path.join(tmpdir(), 'compare-test-site-'))
    const out = mkdtempSync(path.join(tmpdir(), 'compare-test-report-'))
    // The backup of the same page calls the old host by its full address, which makes every call cross-origin.
    writeFileSync(
      path.join(dir, 'index.html'),
      `<!doctype html><html lang="vi"><meta charset="utf-8"><title>t</title><p>Trang thử</p>${syncScript(origin)}`,
    )
    const browser = await chromium.launch()
    try {
      const results = await comparePage(browser, { name: 'P0', live: `${origin}/page`, dir }, out)

      // Only plain reads outside /api reached the host: no write, no API call, no preflight, no WebSocket (from the
      // page or a worker), on any redirect hop.
      expect(seen.length).toBeGreaterThan(0)
      for (const request of seen) {
        expect(request).toMatch(/^(GET|HEAD) /)
        expect(isApiPath(request.split(' ')[1] ?? '')).toBe(false)
      }
      expect(seen).toEqual(expect.arrayContaining(['GET /ok.txt', 'GET /old', 'GET /chain2']))
      // Each side lists every one of these attempts: the backup calls the old host cross-origin, the live page
      // same-origin (blob: worker URLs differ by origin, so the lists are not compared with each other).
      const blocked = [
        `POST 127.0.0.1:${port}/api/state`,
        `POST 127.0.0.1:${port}/sync`,
        `POST 127.0.0.1:${port}/save`,
        `POST localhost:${port}/api/state`,
        `GET 127.0.0.1:${port}/%61pi/state`,
        `GET 127.0.0.1:${port}/api/state`,
        `GET 127.0.0.1:${port}/api/chain`,
        `GET 127.0.0.1:${port}/api/pixel`,
        `POST 127.0.0.1:${port}/beacon-now`,
        `POST 127.0.0.1:${port}/keep`,
        `POST 127.0.0.1:${port}/api/form`,
        `WS 127.0.0.1:${port}/ws`,
        expect.stringMatching(/^WORKER blob:/),
        expect.stringMatching(/^SHAREDWORKER blob:/),
      ]
      for (const r of results) {
        // The live page arrived gzip-compressed: its text only matches if it was decoded exactly once.
        expect(r.textMatch).toBe(true)
        expect(r.live.textLength).toBeGreaterThan(0)
        expect(r.live.blockedRequests).toEqual(expect.arrayContaining(blocked))
        expect(r.local.blockedRequests).toEqual(expect.arrayContaining(blocked))
        // A redirect loop is given up after MAX_REDIRECTS hops and reported as a failed request.
        expect(r.live.failedRequests).toContain('/loop')
        expect(r.live.consoleErrors.filter((e) => e.includes('ERR_BLOCKED_BY_CLIENT'))).toEqual([])
      }
    } finally {
      await browser.close()
      host.close()
      for (const folder of [dir, out]) rmSync(folder, { recursive: true, force: true })
    }
  })
})
