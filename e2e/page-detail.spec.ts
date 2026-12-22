import { expect, type Page, test } from '@playwright/test'

// The hub's screen about one page and the way to it. Its sections have their own specs; the API is mocked.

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

async function mockApi(page: Page, entry = ENTRY) {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: { code: 'not_found' } } }))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [entry] } }))
}

test('opens from the card without opening the page itself, and goes back', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Quản lý Cài đặt máy chủ' }).click()
  await expect(page).toHaveURL(/\/pages\/cai-dat$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Cài đặt máy chủ' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Mở trang' })).toHaveAttribute('href', '/go/cai-dat')
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toBeVisible()
})

test('does not offer to open a page that was taken down', async ({ page }) => {
  await mockApi(page, { ...ENTRY, visibility: 'gone' })
  await page.goto('/pages/cai-dat')
  await expect(page.getByRole('heading', { level: 1, name: 'Cài đặt máy chủ' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Mở trang' })).toHaveCount(0)
})

test('says so when the page is not in the catalog or the address is invalid', async ({ page }) => {
  await mockApi(page)
  for (const slug of ['khong-co', 'Sai_Slug']) {
    await page.goto(`/pages/${slug}`)
    await expect(page.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeVisible()
  }
})

test('an address the hub does not have says so in Vietnamese and leads back to the catalog', async ({ page }) => {
  await mockApi(page)
  await page.goto('/khong-co-man-hinh-nay')
  await expect(page.getByRole('heading', { level: 1, name: 'Không có địa chỉ này' })).toBeVisible()
  await expect(page).toHaveTitle(/Không có địa chỉ này/)
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toBeVisible()
})

test('sends a signed-out visitor to the login screen', async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ status: 401, json: { error: { code: 'unauthorized' } } }))
  for (const path of ['/pages/cai-dat', '/publish', '/settings']) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/login$/)
  }
})
