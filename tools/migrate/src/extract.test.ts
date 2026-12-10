import { describe, expect, it } from 'vitest'
import { externalHost, extractRefs, isApiPath, kindOf, pathToFile, sameOriginPath } from './extract.ts'

const base = new URL('https://demo.example.test/docs/page.html')

describe('kindOf', () => {
  it.each([
    ['/', '', 'html'],
    ['/a.html', '', 'html'],
    ['/app.webmanifest', '', 'manifest'],
    ['/manifest.json', 'application/json', 'manifest'],
    ['/ngsw.json', 'application/json', 'ngsw'],
    ['/styles.css', '', 'css'],
    ['/main-ABC.js', '', 'js'],
    ['/logo.png', 'image/png', 'other'],
  ])('%s (%s) → %s', (path, ct, kind) => {
    expect(kindOf(path, ct)).toBe(kind)
  })
})

describe('extractRefs', () => {
  it('finds HTML attributes, srcset, manifest link and inline CSS/JS references', () => {
    const html = `<!doctype html><html><head>
      <link rel="manifest" href="manifest.json"><link rel=icon href=/favicon.svg>
      <style>body{background:url('img/bg.png')}</style></head><body>
      <img src="a.png" srcset="b.png 1x, c@2x.png 2x"><a href="#top">top</a>
      <script>navigator.serviceWorker.register('./sw.js')</script></body></html>`
    expect(extractRefs('html', html)).toEqual(
      expect.arrayContaining(['manifest.json', '/favicon.svg', 'img/bg.png', 'a.png', 'b.png', 'c@2x.png', './sw.js']),
    )
  })

  it('does not read JavaScript assignments or URL APIs as file paths', () => {
    const html = `<script>img.src = r.result; a.href = url; const u = URL.createObjectURL(blob)</script>
      <img src=photo.png alt=x>`
    const refs = extractRefs('html', html)
    expect(refs).toContain('photo.png')
    expect(refs).not.toEqual(expect.arrayContaining(['r.result;']))
    expect(refs.some((r) => /^(r\.result|url|blob)/.test(r))).toBe(false)
  })

  it('finds CSS url() and @import', () => {
    expect(extractRefs('css', `@import "base.css"; .x{src:url(fonts/a.woff2) format('woff2')}`)).toEqual(
      expect.arrayContaining(['base.css', 'fonts/a.woff2']),
    )
  })

  it('finds importScripts and asset paths in JS', () => {
    const js = `importScripts('workbox.js', "extra.js"); const chunk = "chunk-ABC123.js"; fetch('/data/list.json')`
    expect(extractRefs('js', js)).toEqual(
      expect.arrayContaining(['workbox.js', 'extra.js', 'chunk-ABC123.js', '/data/list.json']),
    )
  })

  it('reads icons from a web manifest and assets from an Angular ngsw.json', () => {
    const manifest = JSON.stringify({ start_url: '/', icons: [{ src: 'icons/192.png' }, { src: 'icons/512.png' }] })
    expect(extractRefs('manifest', manifest)).toEqual(['icons/192.png', 'icons/512.png', '/'])
    const ngsw = JSON.stringify({ hashTable: { '/index.html': 'h1', '/main-X.js': 'h2' }, assetGroups: [] })
    expect(extractRefs('ngsw', ngsw)).toEqual(['/index.html', '/main-X.js'])
  })

  it('ignores invalid JSON instead of throwing', () => {
    expect(extractRefs('manifest', '{not json')).toEqual([])
  })
})

describe('sameOriginPath / externalHost', () => {
  it('resolves relative paths against the page and drops query and hash', () => {
    expect(sameOriginPath('img/a.png?v=2#x', base)).toBe('/docs/img/a.png')
    expect(sameOriginPath('../top.css', base)).toBe('/top.css')
  })

  it('rejects other origins and non-file schemes', () => {
    expect(sameOriginPath('https://fonts.example.test/a.css', base)).toBeNull()
    expect(sameOriginPath('data:image/png;base64,AAAA', base)).toBeNull()
    expect(sameOriginPath('#section', base)).toBeNull()
    expect(sameOriginPath('mailto:a@example.test', base)).toBeNull()
  })

  it('reports external hosts only for http(s)', () => {
    expect(externalHost('https://cdn.example.test/x.js', base)).toBe('cdn.example.test')
    expect(externalHost('/local.js', base)).toBeNull()
    expect(externalHost('data:text/plain,hi', base)).toBeNull()
  })
})

describe('pathToFile', () => {
  it.each([
    ['/', 'index.html'],
    ['/docs/', 'docs/index.html'],
    ['/a%20b.png', 'a b.png'],
    ['/assets/main.js', 'assets/main.js'],
  ])('%s → %s', (pathname, file) => {
    expect(pathToFile(pathname)).toBe(file)
  })

  it.each([
    '/%2e%2e/secret',
    '/a/%2E%2E/b',
    '/bad%5Cname',
    '/c:x',
    '/%E0%A4%A',
    '/nul%00byte.png',
    '/CON',
    '/aux.txt',
    '/dir./file.js',
    '/trailing%20',
    '/COM%C2%B9.js',
    '/lpt%C2%B2',
    '/CONIN$',
    '/conout$.txt',
    '/api/.git/config',
    '/.GIT',
    '/GIT~1/HEAD',
  ])('rejects unsafe %s', (pathname) => {
    expect(pathToFile(pathname)).toBeNull()
  })

  it('keeps names that only resemble unsafe ones', () => {
    expect(pathToFile('/.github/x.yml')).toBe('.github/x.yml')
    expect(pathToFile('/console.js')).toBe('console.js')
    expect(pathToFile('/com.js')).toBe('com.js')
  })
})

describe('isApiPath', () => {
  it.each(['/api', '/api/', '/api/sync', '/API/state', '//api/x', '/%61pi/x', '/%2Fapi/x', '/%61pi/%zz', '/%61pi/%'])(
    '%s is an API path',
    (p) => {
      expect(isApiPath(p)).toBe(true)
    },
  )

  it.each(['/', '/apis.html', '/docs/api/x', '/rapid', '/%E0%A4%A'])('%s is not', (p) => {
    expect(isApiPath(p)).toBe(false)
  })
})
