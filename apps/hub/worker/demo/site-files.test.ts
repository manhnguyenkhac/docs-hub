import { describe, expect, it } from 'vitest'
import { type DeployedSite, serveSite } from './site-files.ts'

const FILES: Record<string, string> = {
  'index.html': 'trang đầu',
  'bai.html': 'bài',
  'muc/index.html': 'mục',
  'anh/a.png': 'png',
  _headers: '/*\n  X-Test: 1',
}

function site(overrides: Partial<DeployedSite> = {}, files = FILES): DeployedSite {
  const read = async (path: string) => files[path] ?? null
  return { slug: 'trang-mau', commit: 'a'.repeat(40), entry: 'index.html', spa: false, read, ...overrides }
}
const get = (path: string, from = site()) => serveSite(from, `http://trang-mau.localhost:5186${path}`)

// The answers of `wrangler pages dev` for the same files.
describe('files of a page', () => {
  it.each([
    ['/', 'trang đầu', 'text/html; charset=utf-8'],
    ['/?a=1', 'trang đầu', 'text/html; charset=utf-8'],
    ['/bai', 'bài', 'text/html; charset=utf-8'],
    ['/muc/', 'mục', 'text/html; charset=utf-8'],
    ['/anh/a.png', 'png', 'image/png'],
  ])('serves %s', async (path, text, type) => {
    const response = await get(path)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(text)
    expect(response.headers.get('Content-Type')).toBe(type)
  })

  it.each([
    ['/index.html', '/'],
    ['/index', '/'],
    ['/bai.html?a=1', '/bai?a=1'],
    ['/bai/', '/bai'],
    ['/muc', '/muc/'],
    ['/muc/index.html', '/muc/'],
  ])('redirects %s to the one address of the file', async (path, location) => {
    const response = await get(path)
    expect(response.status).toBe(308)
    expect(response.headers.get('Location')).toBe(location)
  })

  it('tells the gate which page and commit it is', async () => {
    expect(await (await get('/__hub/page.json')).json()).toEqual({ slug: 'trang-mau', commit: 'a'.repeat(40) })
  })

  it.each(['/khong-co', '/anh', '/_headers', '/%E0%A4%A'])(
    'answers 404 for %s with a page in Vietnamese',
    async (path) => {
      const response = await get(path)
      expect(response.status).toBe(404)
      expect(await response.text()).toContain('Không tìm thấy trang')
    },
  )

  it('answers a path it does not know with the 404 page of the site, or with the app of a one-page app', async () => {
    const own = await get('/khong-co', site({}, { ...FILES, '404.html': 'lạc đường' }))
    expect(own.status).toBe(404)
    expect(await own.text()).toBe('lạc đường')
    const app = await get('/don-hang/7', site({ spa: true }))
    expect(app.status).toBe(200)
    expect(await app.text()).toBe('trang đầu')
  })
})
