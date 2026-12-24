import { expect, type Page, type Route, test } from '@playwright/test'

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

/** The one message of the catalog; an alert without text only waits for the next one. */
const catalogAlert = (page: Page) =>
  page.getByRole('region', { name: 'Danh mục' }).getByRole('alert').filter({ hasText: /\S/ })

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
  const link = list.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })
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
    await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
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
  await expect(card('Bản nháp quy trình')).toContainText('Đưa lên mạng bị lỗi')
})

test('opens the page from anywhere on its card, and its screen from the button in the corner', async ({ page }) => {
  await mockApi(page)
  await page.route('**/go/cai-dat', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Trang đã mở</title>' }),
  )
  await page.goto('/')
  const card = page.getByRole('article').filter({ hasText: 'Cài đặt máy chủ' })
  const link = card.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })
  const manage = card.getByRole('link', { name: 'Quản lý Cài đặt máy chủ' })
  await link.focus()
  await page.keyboard.press('Tab')
  await expect(manage).toBeFocused()

  // The bottom edge of the card and the text in it, not only the title.
  const box = await card.boundingBox()
  for (const position of [
    { x: 12, y: (box?.height ?? 0) - 6 },
    { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) / 2 },
  ]) {
    await card.click({ position })
    await expect(page).toHaveTitle('Trang đã mở')
    await page.goBack()
    await expect(card).toBeVisible()
  }
  await manage.click()
  await expect(page).toHaveURL(/\/pages\/cai-dat$/)
})

test('renders page.json text as text, never as HTML', async ({ page }) => {
  await mockApi(page, {
    pages: [entry('la', '<img src=x onerror="window.__xss=1">Trang lạ', { searchText: 'trang la', tags: ['<b>'] })],
  })
  await page.goto('/')
  await expect(
    page.getByRole('link', { name: '<img src=x onerror="window.__xss=1">Trang lạ', exact: true }),
  ).toBeVisible()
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
  await expect(catalogAlert(page)).toHaveText('Không tải được danh mục. Vui lòng thử lại.')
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

test('keeps the header on one line on every phone', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  const title = page.getByRole('heading', { level: 1, name: 'docs-hub' })
  const controls = [
    page.getByRole('link', { name: 'Đăng trang' }),
    page.getByRole('link', { name: 'Cài đặt', exact: true }),
    page.getByRole('button', { name: 'Đăng xuất' }),
  ]
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 800 })
    const box = await title.boundingBox()
    // One line of text, next to the buttons.
    expect(box?.height).toBeLessThan(40)
    for (const control of controls) {
      const button = await control.boundingBox()
      expect(button?.width).toBeGreaterThanOrEqual(44)
      expect(button?.height).toBeGreaterThanOrEqual(44)
      expect(button?.x).toBeGreaterThanOrEqual((box?.x ?? 0) + (box?.width ?? 0))
      expect(Math.abs((button?.y ?? 0) + 22 - ((box?.y ?? 0) + (box?.height ?? 0) / 2))).toBeLessThan(4)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
})

test('wraps a long title with no spaces instead of scrolling sideways', async ({ page }) => {
  const title = `trang-${'rat-dai-khong-co-khoang-trang'.repeat(3)}`
  await mockApi(page, {
    pages: [entry('dai', title, { searchText: 'dai', summary: 'x'.repeat(120), tags: ['y'.repeat(80)] })],
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
})

test('says when the network is down', async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ json: OWNER }))
  await page.route('**/api/pages', (route) => route.abort('internetdisconnected'))
  await page.goto('/')
  await expect(catalogAlert(page)).toHaveText('Không có kết nối mạng. Kiểm tra mạng rồi thử lại.')
  await expect(page.getByRole('button', { name: 'Thử lại' })).toBeVisible()
})

test.describe('on a device outside Vietnam', () => {
  test.use({ timezoneId: 'America/New_York' })

  test('says in Vietnamese time when the saved copy was made', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-12T18:05:00.000Z'))
    await mockApi(page)
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
    await page.route('**/api/pages', (route) => route.abort('internetdisconnected'))
    await page.reload()
    await expect(page.getByText('Đang xem bản đã lưu lúc 01:05 13/12/2026;')).toBeVisible()
  })
})

test('keeps the search when the owner comes back from a page', async ({ page }) => {
  await mockApi(page)
  await page.route('**/go/cai-dat', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Trang</title>' }),
  )
  await page.goto('/')
  await page.getByRole('searchbox', { name: 'Tìm trang' }).fill('cai dat')
  await expect(page).toHaveURL(/q=cai/)
  await page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true }).click()
  await page.waitForURL('**/go/cai-dat')

  await page.goBack()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toHaveValue('cai dat')
  await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(1)
})

/** 320 px wide with the text twice as large (WCAG 1.4.4 and 1.4.10): nothing may scroll sideways. */
async function makeNarrow(page: Page): Promise<() => Promise<boolean>> {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  return () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
}

test('the filters share one row, and get a row each when the text is twice as large', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  const boxes = async () =>
    Promise.all(['Loại', 'Trạng thái', 'Dự án'].map((name) => page.getByLabel(name, { exact: true }).boundingBox()))
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 })
    expect(new Set((await boxes()).map((box) => box?.y)).size).toBe(1)
  }
  const fits = await makeNarrow(page)
  const large = await boxes()
  expect(new Set(large.map((box) => box?.y)).size).toBe(3)
  // Side by side each had room for one letter.
  for (const box of large) expect(box?.width).toBeGreaterThan(200)
  expect(await fits()).toBe(true)
})

test('a saved catalog says why it shows and offers to try again', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
  const cut = (route: Route) => route.abort('internetdisconnected')
  await page.route('**/api/pages', cut)
  await page.reload()
  const notice = page.getByRole('status').filter({ hasText: 'Không kết nối được hub.' })
  await expect(notice).toContainText(/Đang xem bản đã lưu lúc .*; mở trang cần có mạng\./)
  await page.unroute('**/api/pages', cut)
  await notice.getByRole('button', { name: 'Thử lại' }).click()
  await expect(notice).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
})

test('a sign-out whose answer is lost asks the hub whether this device is still signed in', async ({ page }) => {
  await mockApi(page)
  let signedIn = true
  let lose = true
  await page.route('**/api/auth/sign-out', (route) => {
    signedIn = !lose
    return route.abort('connectionreset')
  })
  await page.route('**/api/me', (route) =>
    signedIn
      ? route.fulfill({ json: OWNER })
      : route.fulfill({ status: 401, json: { error: { code: 'unauthorized' } } }),
  )
  await page.goto('/')
  lose = false
  // Still signed in: the sign-out did not happen.
  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'đăng xuất' })).toHaveText(
    'Không đăng xuất được. Vui lòng thử lại.',
  )
  signedIn = true
  lose = true
  // Signed out after all: no failure is claimed.
  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await expect(page).toHaveURL(/\/login$/)
})

test('the header fits 320 px with text twice as large', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Cài đặt máy chủ', exact: true })).toBeVisible()
  const fits = await makeNarrow(page)
  expect(await fits()).toBe(true)
  await expect(page.getByRole('button', { name: 'Đăng xuất' })).toBeInViewport()
})
