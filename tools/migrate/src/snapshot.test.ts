import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isApiPath } from './extract.ts'
import { snapshot } from './snapshot.ts'

const ORIGIN = 'https://demo.example.test'
const INDEX = `<!doctype html><html><head><link rel="manifest" href="/manifest.json">
  <link rel="stylesheet" href="https://fonts.example.test/css"></head>
  <body><img src="img/logo.png"><script>navigator.serviceWorker.register('/sw.js')</script>
  <script>const missing = "gone.js"; const external = "https://cdn.example.test/lib.js"</script></body></html>`

const SITE: Record<string, { body: string; type: string }> = {
  '/': { body: INDEX, type: 'text/html; charset=utf-8' },
  '/index.html': { body: INDEX, type: 'text/html; charset=utf-8' },
  '/manifest.json': {
    body: JSON.stringify({ start_url: '/index.html', icons: [{ src: '/icons/192.png' }] }),
    type: 'application/json',
  },
  '/sw.js': { body: "importScripts('/sw-helper.js'); const precache = ['/offline.html']", type: 'text/javascript' },
  '/sw-helper.js': { body: '// helper', type: 'text/javascript' },
  '/offline.html': { body: '<p>offline</p>', type: 'text/html' },
  '/img/logo.png': { body: 'PNG', type: 'image/png' },
  '/icons/192.png': { body: 'PNG192', type: 'image/png' },
}

/** Fake host: known paths, an SPA-style fallback for /gone.js, 404 otherwise. */
const respond = (url: URL, body: string, init: ResponseInit) =>
  Object.defineProperty(new Response(body, init), 'url', { value: url.href })

const fakeFetch = (async (input: URL | RequestInfo) => {
  const url = new URL(String(input))
  const hit = SITE[url.pathname]
  if (hit) return respond(url, hit.body, { headers: { 'content-type': hit.type } })
  if (url.pathname === '/gone.js') return respond(url, INDEX, { headers: { 'content-type': 'text/html' } })
  return respond(url, 'not found', { status: 404 })
}) as typeof fetch

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('snapshot', () => {
  it('downloads every same-origin file the page needs, including manifest icons and service worker imports', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    const result = await snapshot(`${ORIGIN}/`, dir, fakeFetch)

    expect(result.files.map((f) => f.path)).toEqual([
      'icons/192.png',
      'img/logo.png',
      'index.html',
      'manifest.json',
      'offline.html',
      'sw-helper.js',
      'sw.js',
    ])
    expect(readFileSync(path.join(dir, 'index.html'), 'utf8')).toBe(INDEX)
    expect(result.files.find((f) => f.path === 'img/logo.png')?.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('records SPA fallbacks and 404s as missing instead of saving them', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    const result = await snapshot(`${ORIGIN}/`, dir, fakeFetch)

    expect(result.missing).toContainEqual({
      path: '/gone.js',
      reason: 'served the HTML fallback (file does not exist)',
    })
    expect(result.files.some((f) => f.path === 'gone.js')).toBe(false)
  })

  it('lists external hosts without downloading from them', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    const result = await snapshot(`${ORIGIN}/`, dir, fakeFetch)

    expect(result.externalHosts).toEqual(['cdn.example.test', 'fonts.example.test'])
  })

  it('also crawls extra paths that nothing links to, such as files found in the deployment list', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    const pages = {
      ...SITE,
      '/tools%20(1).html': { body: '<link rel="stylesheet" href="tools.css">', type: 'text/html' },
      '/tools.css': { body: 'p{}', type: 'text/css' },
    } as Record<string, { body: string; type: string }>
    const withTools = (async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      const hit = pages[url.pathname]
      return hit
        ? respond(url, hit.body, { headers: { 'content-type': hit.type } })
        : respond(url, 'not found', { status: 404 })
    }) as typeof fetch

    const plain = await snapshot(`${ORIGIN}/`, dir, withTools)
    expect(plain.files.map((f) => f.path)).not.toContain('tools (1).html')
    expect(plain.extra).toBeUndefined()

    rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    const seeded = await snapshot(`${ORIGIN}/`, dir, withTools, { extra: ['tools (1).html', '/index.html'] })
    expect(seeded.files.map((f) => f.path)).toEqual(expect.arrayContaining(['tools (1).html', 'tools.css']))
    expect(seeded.files.filter((f) => f.path === 'index.html')).toHaveLength(1)
    expect(seeded.extra).toEqual(['tools (1).html', '/index.html'])
    expect(readFileSync(path.join(dir, 'tools (1).html'), 'utf8')).toContain('tools.css')
  })
})

describe('snapshot resilience', () => {
  const PAGE = `<!doctype html><link href="a"><script src="a/b.js"></script><img src="ok.png"><img src="boom.png">
    <link rel="stylesheet" href="styles.css"><img src="Logo.png"><img src="logo.png"><a href="/api/sync">export</a>`
  const requested: string[] = []
  const tricky = (async (input: URL | RequestInfo) => {
    const url = new URL(String(input))
    requested.push(url.pathname)
    switch (url.pathname) {
      case '/':
        return respond(url, PAGE, { headers: { 'content-type': 'text/html' } })
      case '/a': // extensionless file, later also needed as a folder for /a/b.js
        return respond(url, 'A', { headers: { 'content-type': 'text/plain' } })
      case '/a/b.js':
      case '/ok.png':
      case '/Logo.png':
        return respond(url, 'x', { headers: { 'content-type': 'application/octet-stream' } })
      case '/boom.png':
        throw new TypeError('network down')
      case '/styles.css': // a different HTML page, but an HTML answer for .css can only be a fallback
        return respond(url, '<p>Not found</p>', { headers: { 'content-type': 'text/html' } })
      default:
        return respond(url, 'not found', { status: 404 })
    }
  }) as typeof fetch

  it('records failures per path and keeps crawling', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    requested.length = 0
    const result = await snapshot(`${ORIGIN}/`, dir, tricky)
    const reason = (p: string) => result.missing.find((m) => m.path === p)?.reason ?? ''

    expect(result.files.map((f) => f.path)).toEqual(['a', 'index.html', 'Logo.png', 'ok.png'])
    expect(reason('/boom.png')).toMatch(/^error: network down/)
    expect(reason('/a/b.js')).toMatch(/^error: /)
    expect(reason('/styles.css')).toBe('served the HTML fallback (file does not exist)')
    expect(reason('/logo.png')).toBe('same name as Logo.png except letter case')
    expect(reason('/api/sync')).toBe('API endpoint, not downloaded')
    expect(requested).not.toContain('/api/sync')
  })
})

describe('snapshot redirects', () => {
  const PAGE =
    '<link rel="stylesheet" href="moved.css"><img src="to-api.png"><img src="away.png"><img src="loop.png">' +
    '<img src="n10.png"><img src="n11.png">'
  const requested: string[] = []
  const redirect = (url: URL, location: string) => respond(url, '', { status: 302, headers: { location } })
  const host = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input))
    requested.push(url.href)
    if (init?.redirect !== 'manual') throw new Error('redirects must be followed by hand')
    switch (url.pathname) {
      case '/':
        return respond(url, PAGE, { headers: { 'content-type': 'text/html' } })
      case '/moved.css':
        return redirect(url, '/css/real.css')
      case '/css/real.css': // its relative reference means /css/bg.png, not /bg.png
        return respond(url, 'p{background:url(bg.png)}', { headers: { 'content-type': 'text/css' } })
      case '/css/bg.png':
        return respond(url, 'png', { headers: { 'content-type': 'image/png' } })
      case '/n0.png':
        return respond(url, 'png', { headers: { 'content-type': 'image/png' } })
      case '/to-api.png': // e.g. an old path the host now sends to its sync function
        return redirect(url, '/hop.png')
      case '/hop.png':
        return redirect(url, '/%61pi/state')
      case '/away.png':
        return redirect(url, 'https://other.example.test/away.png')
      case '/loop.png':
        return redirect(url, '/loop.png')
      default: {
        // /n<k>.png is k redirects away from /n0.png
        const k = /^\/n(\d+)\.png$/.exec(url.pathname)?.[1]
        if (k) return redirect(url, `/n${Number(k) - 1}.png`)
        return respond(url, 'not found', { status: 404 })
      }
    }
  }) as typeof fetch

  it('follows redirects within the origin, one hop at a time, and never into an API or another origin', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'snapshot-test-'))
    requested.length = 0
    const result = await snapshot(`${ORIGIN}/`, dir, host)
    const reason = (p: string) => result.missing.find((m) => m.path === p)?.reason ?? ''

    expect(result.files.map((f) => f.path).sort()).toEqual(['css/bg.png', 'index.html', 'moved.css', 'n10.png'])
    expect(readFileSync(path.join(dir, 'moved.css'), 'utf8')).toBe('p{background:url(bg.png)}')
    expect(result.files.find((f) => f.path === 'moved.css')?.redirectedTo).toBe('/css/real.css')
    expect(result.files.find((f) => f.path === 'n10.png')?.redirectedTo).toBe('/n0.png') // exactly 10 redirects
    expect(result.files.find((f) => f.path === 'index.html')?.redirectedTo).toBeUndefined()
    expect(reason('/n11.png')).toBe('more than 10 redirects')
    expect(requested).not.toContain(`${ORIGIN}/bg.png`)
    expect(reason('/to-api.png')).toBe('redirected to an API endpoint, not downloaded')
    expect(reason('/away.png')).toBe('redirected to another origin')
    expect(reason('/loop.png')).toBe('more than 10 redirects')
    expect(requested).toContain(`${ORIGIN}/hop.png`)
    expect(requested.filter((u) => isApiPath(new URL(u).pathname))).toEqual([])
    expect(requested.filter((u) => new URL(u).origin !== ORIGIN)).toEqual([])
  })
})
