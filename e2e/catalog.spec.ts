import { expect, type Page, test } from '@playwright/test'

// Catalog screen (T2.7). The hub API is mocked with page.route (invented data); GET /api/pages itself is covered by
// apps/hub/worker/routes/pages.test.ts.

const OWNER = { name: 'Chủ sở hữu', image: null }
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

function entry(slug: string, title: string, fields: Record<string, unknown> = {}) {
  return {
    slug,
    title,
    type: 'runbook',
    project: 'Dự án A',
    customer: null,
    status: 'active',
    summary: null,
    tags: [],
    appliesTo: null,
    verifiedAt: null,
    visibility: 'private',
    deployStatus: 'live',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...fields,
  }
}

// searchText is what the reconcile stores: viFold of the page fields.
const PAGES = [
  entry('cai-dat', 'Cài đặt máy chủ', {
    customer: 'Khách hàng B',
    summary: 'Hướng dẫn từng bước',
    tags: ['máy chủ'],
    verifiedAt: daysAgo(10),
    searchText: 'cai dat may chu huong dan tung buoc du an a khach hang b may chu cai-dat',
  }),
  entry('so-tay', 'Sổ tay ghi chép', {
    type: 'handbook',
    project: 'Cá nhân',
    visibility: 'public',
    verifiedAt: '2020-01-01',
    searchText: 'so tay ghi chep ca nhan so-tay',
  }),
  entry('nhap', 'Bản nháp quy trình', {
    type: 'note',
    status: 'draft',
    deployStatus: 'failed',
    visibility: 'password',
    searchText: 'ban nhap quy trinh du an a nhap',
  }),
]

async function mockApi(page: Page, pages: unknown = { pages: PAGES }, status = 200) {
  await page.route('**/api/me', (route) => route.fulfill({ json: OWNER }))
  await page.route('**/api/pages', (route) => route.fulfill({ status, json: pages }))
}

test('finds "Cài đặt…" by typing "cai dat" and opens it within 10 s', async ({ page }) => {
  await mockApi(page)
  await page.route('**/go/cai-dat', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>Cài đặt máy chủ</title><h1>Trang</h1>',
    }),
  )
  // Warm up the Vite dev server first: its on-demand compile is not part of the hub's own load time.
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'docs-hub' })).toBeVisible()
  const started = Date.now()

  await page.goto('/')
  const box = page.getByRole('searchbox', { name: 'Tìm trang' })
  await box.fill('cai dat')

  const list = page.getByRole('list')
  await expect(list.getByRole('listitem')).toHaveCount(1)
  const link = list.getByRole('link', { name: 'Cài đặt máy chủ' })
  await expect(link).toBeVisible()
  await expect(page.getByText('1 / 3 trang')).toBeVisible()
  await link.click()
  await page.waitForURL('**/go/cai-dat')
  await expect(page).toHaveTitle('Cài đặt máy chủ')
  expect(Date.now() - started).toBeLessThan(10_000)
})

test('matches with or without accents and in any word order', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  const box = page.getByRole('searchbox', { name: 'Tìm trang' })
  for (const query of ['Cài Đặt', 'chu may', 'KHÁCH HÀNG B', 'cai-dat']) {
    await box.fill(query)
    await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'Cài đặt máy chủ' })).toBeVisible()
  }
  await box.fill('không có trang này')
  await expect(page.getByText('Không có trang nào khớp.')).toBeVisible()
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click()
  await expect(box).toHaveValue('')
  await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(3)
})

test('keeps the search and filters in the URL across a reload', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  await page.getByLabel('Loại').selectOption({ label: 'Runbook' })
  await page.getByLabel('Dự án').selectOption('Dự án A')
  await page.getByRole('searchbox', { name: 'Tìm trang' }).fill('may chu')
  await expect(page).toHaveURL(/q=may/)
  await expect(page).toHaveURL(/type=runbook/)

  await page.reload()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toHaveValue('may chu')
  await expect(page.getByLabel('Loại')).toHaveValue('runbook')
  await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(1)

  await page.getByLabel('Trạng thái').selectOption({ label: 'Nháp' })
  await expect(page.getByText('Không có trang nào khớp.')).toBeVisible()
})

test('opens an old bookmark with unknown or invalid filters as the plain list', async ({ page }) => {
  await mockApi(page)
  await page.goto(`/?type=slides&status=deleted&project=%20&q=${'x'.repeat(300)}`)
  await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(3)
  await expect(page.getByText('3 trang', { exact: true })).toBeVisible()
})

test('shows access level, status, deploy problems and pages to check again', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  const card = (title: string) => page.getByRole('listitem').filter({ has: page.getByRole('link', { name: title }) })

  await expect(card('Cài đặt máy chủ')).toContainText('Runbook · Dự án A · Khách hàng B')
  await expect(card('Cài đặt máy chủ')).toContainText('Riêng tư')
  await expect(card('Cài đặt máy chủ')).toContainText('#máy chủ')
  await expect(card('Cài đặt máy chủ')).not.toContainText('Cần kiểm lại')
  await expect(card('Sổ tay ghi chép')).toContainText('Công khai')
  await expect(card('Sổ tay ghi chép')).toContainText('Cần kiểm lại (xác minh 01/01/2020)')
  await expect(card('Bản nháp quy trình')).toContainText('Mật khẩu')
  await expect(card('Bản nháp quy trình')).toContainText('Nháp')
  await expect(card('Bản nháp quy trình')).toContainText('Deploy lỗi')
})

test('renders page.json text as text, never as HTML', async ({ page }) => {
  await mockApi(page, {
    pages: [entry('la', '<img src=x onerror="window.__xss=1">Trang lạ', { searchText: 'trang la', tags: ['<b>'] })],
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: '<img src=x onerror="window.__xss=1">Trang lạ' })).toBeVisible()
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined()
  expect(await page.locator('main img').count()).toBe(0)
})

test('explains an empty catalog', async ({ page }) => {
  await mockApi(page, { pages: [] })
  await page.goto('/')
  await expect(page.getByText('Chưa có trang nào.')).toBeVisible()
})

test('offers a retry when the catalog cannot load', async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: OWNER }))
  let fail = true
  await page.route('**/api/pages', (route) =>
    fail
      ? route.fulfill({ status: 500, json: { error: { code: 'internal_error', message: 'Internal error' } } })
      : route.fulfill({ json: { pages: PAGES } }),
  )
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Danh mục' }).getByRole('alert')).toHaveText(
    'Không tải được danh mục. Vui lòng thử lại.',
  )
  fail = false
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(3)
})

test('goes back to the login screen when the session ends', async ({ page }) => {
  let signedIn = true
  await page.route('**/api/me', (route) =>
    signedIn
      ? route.fulfill({ json: OWNER })
      : route.fulfill({ status: 401, json: { error: { code: 'unauthorized', message: 'Sign-in required' } } }),
  )
  await page.route('**/api/pages', (route) => {
    signedIn = false
    return route.fulfill({ status: 401, json: { error: { code: 'unauthorized', message: 'Sign-in required' } } })
  })
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
})

test('controls are large enough to touch', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  for (const control of [
    page.getByRole('searchbox', { name: 'Tìm trang' }),
    page.getByLabel('Loại'),
    page.getByLabel('Trạng thái'),
    page.getByLabel('Dự án'),
  ]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  // The whole card is the link's target area.
  const card = page.getByRole('listitem').first()
  expect((await card.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
})

test('wraps a long title with no spaces instead of scrolling sideways', async ({ page }) => {
  const title = `trang-${'rat-dai-khong-co-khoang-trang'.repeat(3)}`
  await mockApi(page, {
    pages: [entry('dai', title, { searchText: 'dai', summary: 'x'.repeat(120), tags: ['y'.repeat(80)] })],
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: title })).toBeVisible()
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
})

test('says when the network is down', async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: OWNER }))
  await page.route('**/api/pages', (route) => route.abort('internetdisconnected'))
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Danh mục' }).getByRole('alert')).toHaveText(
    'Không có kết nối mạng. Kiểm tra mạng rồi thử lại.',
  )
  await expect(page.getByRole('button', { name: 'Thử lại' })).toBeVisible()
})

test('keeps the search when the owner comes back from a page', async ({ page }) => {
  await mockApi(page)
  await page.route('**/go/cai-dat', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Trang</title>' }),
  )
  await page.goto('/')
  await page.getByRole('searchbox', { name: 'Tìm trang' }).fill('cai dat')
  await expect(page).toHaveURL(/q=cai/)
  await page.getByRole('link', { name: 'Cài đặt máy chủ' }).click()
  await page.waitForURL('**/go/cai-dat')

  await page.goBack()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toHaveValue('cai dat')
  await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(1)
})
