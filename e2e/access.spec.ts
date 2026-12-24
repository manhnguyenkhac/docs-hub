import { expect, type Locator, type Page, type Route, test } from '@playwright/test'

// The access section of a page's screen (T3.4, T3.5, T4.6) and the sign-in that returns to a page (T3.3). The hub API is
// a small in-memory double (invented data); the rules themselves are covered by apps/hub/worker/routes/access.test.ts
// and go.test.ts.

const DAY_MS = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString()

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
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

interface Link {
  id: number
  label: string
  expiresAt: string
  revokedAt: string | null
  lastUsedAt: string | null
  useCount: number
}
const link = (id: number, label: string, fields: Partial<Link> = {}): Link => ({
  id,
  label,
  expiresAt: inDays(5),
  revokedAt: null,
  lastUsedAt: null,
  useCount: 0,
  ...fields,
})

interface Access {
  visibility: string
  hasPassword: boolean
  url: string | null
  links: Link[]
}

interface Hub {
  access: Access
  /** Method, path below the page and body of every change so far. */
  calls: [method: string, path: string, body: unknown][]
  /** The next change fails with this status and error code. */
  failNext?: { status: number; code: string }
  /** The next change is made, but its answer is lost on the way. */
  loseNext?: boolean
  /** The answer to the next change waits for this. */
  holdNext?: Promise<void>
  /** Reading the access rule fails. */
  failReads?: boolean
}

const PASSWORD = 'abcd-efgh-2345'
const PAGE_URL = 'https://cai-dat.pages.test/'
const SHARE_URL = `https://cai-dat.pages.test/?k=${'A'.repeat(43)}`

/** The answers of the access API, applied to `hub.access`. */
function change(hub: Hub, method: string, path: string, body: Record<string, unknown>): unknown {
  const { access } = hub
  if (method === 'PUT' && path === '/access') access.visibility = String(body.visibility)
  if (path === '/take-down') {
    access.visibility = 'gone'
    for (const entry of access.links) entry.revokedAt ??= new Date().toISOString()
  }
  if (path === '/put-back') access.visibility = 'private'
  if (method === 'DELETE') {
    const revoked = access.links.find((entry) => path === `/links/${entry.id}`)
    if (revoked) revoked.revokedAt = new Date().toISOString()
  }
  if (path === '/access/password') {
    Object.assign(access, { visibility: 'password', hasPassword: true })
    return { password: body.password ?? PASSWORD, access: { slug: ENTRY.slug, ...access } }
  }
  if (path === '/links') {
    const created = link(100, String(body.label), { expiresAt: inDays(Number(body.days)) })
    access.links = [created, ...access.links]
    return { url: SHARE_URL, link: created }
  }
  return { slug: ENTRY.slug, ...access }
}

async function openPage(page: Page, access: Partial<Access> = {}): Promise<Hub> {
  const hub: Hub = {
    access: { visibility: 'private', hasPassword: false, url: PAGE_URL, links: [], ...access },
    calls: [],
  }
  const base = `/api/pages/${ENTRY.slug}`
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: { code: 'not_found' } } }))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) =>
    route.fulfill({ json: { pages: [{ ...ENTRY, visibility: hub.access.visibility }] } }),
  )
  const answer = async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice(base.length)
    if (request.method() === 'GET') {
      if (hub.failReads) return route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } })
      return route.fulfill({ json: { slug: ENTRY.slug, ...hub.access } })
    }
    const body = request.postDataJSON() as Record<string, unknown>
    hub.calls.push([request.method(), path, body])
    const hold = hub.holdNext
    hub.holdNext = undefined
    await hold
    const failure = hub.failNext
    hub.failNext = undefined
    if (failure) return route.fulfill({ status: failure.status, json: { error: { code: failure.code } } })
    const result = change(hub, request.method(), path, body)
    if (hub.loseNext) {
      hub.loseNext = false
      return route.abort('connectionreset')
    }
    return route.fulfill({ json: result })
  }
  for (const path of ['access', 'access/password', 'links', 'links/*', 'take-down', 'put-back']) {
    await page.route(`**${base}/${path}`, answer)
  }
  await page.goto(`/pages/${ENTRY.slug}`)
  // Loaded, not merely "no longer loading": that also holds before the screen is there.
  await expect(level(page)).toHaveCount(1)
  return hub
}

const section = (page: Page) => page.getByRole('region', { name: 'Quyền truy cập' })
const level = (page: Page) => section(page).getByRole('status').filter({ hasText: 'Mức truy cập:' })

async function chooseLevel(page: Page, name: string): Promise<void> {
  await section(page).getByText('Đổi mức truy cập').click()
  await section(page).getByRole('radio', { name }).check()
}

async function expectTouchable(...controls: Locator[]): Promise<void> {
  for (const control of controls) expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
}

test('shows the current level and changes it', async ({ page }) => {
  const hub = await openPage(page)
  await expect(page).toHaveTitle('Cài đặt máy chủ · docs-hub')
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')
  await expect(section(page).getByText('Chỉ bạn xem được, sau khi đăng nhập docs-hub.').first()).toBeVisible()

  await section(page).getByText('Đổi mức truy cập').click()
  const apply = section(page).getByRole('button', { name: 'Áp dụng' })
  await expect(section(page).getByRole('radio', { name: 'Riêng tư' })).toBeChecked()
  await expect(section(page).getByRole('radio', { name: 'Công khai' })).toHaveAccessibleDescription(
    'Ai có địa chỉ cũng xem được.',
  )
  await expect(apply).toBeDisabled()
  await expectTouchable(
    apply,
    section(page).locator('summary').filter({ hasText: 'Đổi mức truy cập' }),
    section(page).locator('label').filter({ hasText: 'Công khai' }),
    section(page).getByRole('button', { name: 'Gỡ trang' }),
  )
  await section(page).getByRole('radio', { name: 'Link chia sẻ' }).check()
  await apply.click()

  await expect(level(page)).toHaveText('Mức truy cập: Link chia sẻ')
  await expect(section(page).getByRole('heading', { name: 'Link chia sẻ' })).toBeVisible()
  await expect(section(page).getByText('Không có link nào còn hạn.')).toBeVisible()
  expect(hub.calls).toEqual([['PUT', '/access', { visibility: 'link' }]])
  // The disclosure closed over the pressed button: the focus is on its summary, not lost.
  await expect(section(page).locator('summary').filter({ hasText: 'Đổi mức truy cập' })).toBeFocused()

  // The catalog card carries the new level.
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: ENTRY.title })).toContainText('Link chia sẻ')
  await expect(page).toHaveTitle('docs-hub')
})

test('keeps what was loaded when the catalog cannot be read again, and says so', async ({ page }) => {
  await openPage(page)
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')
  // No answer: the page screen goes on with the catalog saved on this device, and says so.
  await page.route('**/api/pages', (route) => route.abort('internetdisconnected'))
  await chooseLevel(page, 'Link chia sẻ')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Đang xem bản đã lưu lúc' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: ENTRY.title })).toBeVisible()

  // The hub fails: the catalog loaded before stays, marked as possibly old.
  await page.route('**/api/pages', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } }),
  )
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'danh mục' })).toHaveText(
    'Không làm mới được danh mục. Danh sách dưới đây có thể đã cũ.',
  )
  await expect(page.getByRole('listitem').filter({ hasText: ENTRY.title })).toBeVisible()
})

test('makes a page public only after a confirmation', async ({ page }) => {
  const hub = await openPage(page)
  await chooseLevel(page, 'Công khai')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  const dialog = page.getByRole('dialog', { name: 'Để “Cài đặt máy chủ” ở mức Công khai?' })
  await expect(dialog).toContainText('không cần đăng nhập hay mật khẩu')
  await expect(dialog.getByRole('button', { name: 'Huỷ' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(hub.calls).toEqual([])
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')

  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  hub.failNext = { status: 500, code: 'internal_error' }
  await dialog.getByRole('button', { name: 'Để công khai' }).click()
  // The hub failed while changing: the level read again is still the old one, but nobody can say it was not changed.
  await expect(dialog.getByRole('alert')).toHaveText(
    'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ mức truy cập đã đổi chưa. Lúc kiểm tra lại, hub chưa có thay đổi này nên bạn có thể thử lại.',
  )
  await dialog.getByRole('button', { name: 'Để công khai' }).click()
  await expect(dialog).toBeHidden()
  await expect(level(page)).toHaveText('Mức truy cập: Công khai')
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['PUT /access', 'PUT /access'])
})

const address = (page: Page) => section(page).getByText('Địa chỉ của trang')
const copyAddress = (page: Page) => section(page).getByRole('button', { name: 'Sao chép địa chỉ' })
const copied = (page: Page) => section(page).getByRole('status').filter({ hasText: 'Đã sao chép.' })
const DELAY_TEXT = 'Thay đổi có hiệu lực trong khoảng 30 giây.'

for (const [visibility, name] of [
  ['password', 'Mật khẩu'],
  ['public', 'Công khai'],
]) {
  test(`gives the address of the page at level ${name}`, async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await openPage(page, { visibility, hasPassword: true })
    await expect(section(page).getByText(PAGE_URL, { exact: true })).toBeVisible()
    await expectTouchable(copyAddress(page))
    await copyAddress(page).click()
    await expect(copied(page)).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PAGE_URL)
    await expectNoSidewaysScroll(page)
  })
}

test('shares the address and nothing else', async ({ page }) => {
  await page.addInitScript(() => {
    const shared: unknown[] = []
    Object.assign(window, { shared })
    navigator.share = async (data) => void shared.push(data)
  })
  await openPage(page, { visibility: 'public' })
  await section(page).getByRole('button', { name: 'Chia sẻ địa chỉ' }).click()
  expect(await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual([{ url: PAGE_URL }])
})

test('gives no address when the hub does not know it, or when it opens for the owner only', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'public', url: null })
  await expect(section(page).getByText('Đổi mức truy cập')).toBeVisible()
  await expect(address(page)).toHaveCount(0)

  hub.access.url = PAGE_URL
  await page.reload()
  await expect(address(page)).toBeVisible()
  // A private page opens after the hub's sign-in, and a share link carries its own address.
  for (const name of ['Riêng tư', 'Link chia sẻ']) {
    await chooseLevel(page, name)
    await section(page).getByRole('button', { name: 'Áp dụng' }).click()
    await expect(level(page)).toHaveText(`Mức truy cập: ${name}`)
    await expect(address(page)).toHaveCount(0)
  }
})

test('says next to the address that a change takes a moment', async ({ page }) => {
  await openPage(page, { visibility: 'private' })
  await expect(section(page).getByText(DELAY_TEXT)).toBeHidden()
  await chooseLevel(page, 'Công khai')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Để công khai' }).click()
  await expect(address(page)).toBeVisible()
  await expect(section(page).getByText(DELAY_TEXT).filter({ visible: true })).toHaveCount(1)
  // The open form says it already.
  await section(page).getByText('Đổi mức truy cập').click()
  await expect(section(page).getByText(DELAY_TEXT).filter({ visible: true })).toHaveCount(1)

  // The first password changes the level as well.
  await section(page).getByRole('radio', { name: 'Mật khẩu' }).check()
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Mật khẩu')
  await expect(section(page).getByText(DELAY_TEXT).filter({ visible: true })).toHaveCount(1)
})

test('does not say that a password is copied once the address took its place', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openPage(page, { visibility: 'password', hasPassword: true })
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  const secret = section(page).getByRole('group', { name: 'Mật khẩu của trang' })
  const copySecret = secret.getByRole('button', { name: 'Sao chép' })
  await copySecret.click()
  await expect(secret.getByRole('status')).toHaveText('Đã sao chép.')

  await copyAddress(page).click()
  await expect(secret.getByRole('status')).toBeEmpty()
  await expect(copied(page)).toHaveCount(1)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PAGE_URL)

  await copySecret.click()
  await expect(secret.getByRole('status')).toHaveText('Đã sao chép.')
  await expect(copied(page)).toHaveCount(1)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PASSWORD)
})

test('generates a password, shows it once and copies it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const hub = await openPage(page)
  await chooseLevel(page, 'Mật khẩu')
  // Without a password there is nothing to apply: the form that sets one takes the place of the button.
  await expect(section(page).getByRole('button', { name: 'Áp dụng' })).toHaveCount(0)
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()

  const result = section(page).getByRole('group', { name: 'Mật khẩu của trang' })
  await expect(result).toBeFocused()
  await expect(result).toContainText(PASSWORD)
  await expect(result).toContainText('chỉ hiện một lần')
  await expect(level(page)).toHaveText('Mức truy cập: Mật khẩu')
  expect(hub.calls).toEqual([['POST', '/access/password', {}]])
  await result.getByRole('button', { name: 'Sao chép' }).click()
  await expect(result.getByRole('status')).toHaveText('Đã sao chép.')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PASSWORD)

  await result.getByRole('button', { name: 'Đã lưu, ẩn đi' }).click()
  await expect(page.getByText(PASSWORD)).toHaveCount(0)
  await expect(page.locator(':focus')).toContainText('Đổi mật khẩu')
  await page.reload()
  await expect(section(page).getByRole('heading', { name: 'Đổi mật khẩu' })).toBeVisible()
  await expect(page.getByText(PASSWORD)).toHaveCount(0)
})

test('sets a password of the owner’s own and refuses a short one', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'password', hasPassword: true })
  const input = section(page).getByRole('textbox', { name: 'Mật khẩu tự đặt' })
  await input.fill('ngan-qua')
  await expect(section(page).getByRole('button', { name: 'Đặt mật khẩu này' })).toBeDisabled()
  await input.press('Enter')
  expect(hub.calls).toEqual([])
  await input.fill('mật khẩu của tôi')
  await section(page).getByRole('button', { name: 'Đặt mật khẩu này' }).click()
  await expect(section(page).getByRole('group', { name: 'Mật khẩu của trang' })).toContainText('mật khẩu của tôi')
  expect(hub.calls).toEqual([['POST', '/access/password', { password: 'mật khẩu của tôi' }]])
})

test('says when copying is not possible', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } })
  })
  await openPage(page, { visibility: 'password', hasPassword: true })
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  const result = section(page).getByRole('group', { name: 'Mật khẩu của trang' })
  await result.getByRole('button', { name: 'Sao chép' }).click()
  await expect(result.getByRole('status')).toContainText('Không sao chép được.')
  await expect(result).toContainText(PASSWORD)
})

test('creates a share link, shows its address once and opens the share sheet', async ({ page }) => {
  await page.addInitScript(() => {
    const shared: unknown[] = []
    Object.assign(window, { shared })
    navigator.share = async (data) => void shared.push(data)
  })
  const hub = await openPage(page, { visibility: 'link' })
  const days = section(page).getByRole('combobox', { name: 'Thời hạn' })
  await expect(days.getByRole('option')).toHaveText(['1 ngày', '7 ngày', '30 ngày', '90 ngày'])
  await section(page).getByRole('textbox', { name: 'Gửi cho ai (tuỳ chọn)' }).fill('Khách A')
  await days.selectOption('30 ngày')
  await section(page).getByRole('button', { name: 'Tạo link' }).click()

  const result = section(page).getByRole('group', { name: 'Link đã tạo' })
  await expect(result).toContainText(SHARE_URL)
  expect(hub.calls).toEqual([['POST', '/links', { label: 'Khách A', days: 30 }]])
  await expectNoSidewaysScroll(page)
  await result.getByRole('button', { name: 'Chia sẻ' }).click()
  expect(await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual([{ url: SHARE_URL }])

  await expect(section(page).getByRole('list', { name: 'Link còn hạn' })).toContainText('Khách A')
  await result.getByRole('button', { name: 'Đã lưu, ẩn đi' }).click()
  await expect(page.getByText(SHARE_URL)).toHaveCount(0)
  await expect(section(page).getByRole('button', { name: 'Tạo link' })).toBeVisible()
  await expect(page.locator(':focus')).toContainText('Gửi cho ai (tuỳ chọn)')
})

test('lists links by state and revokes one after a confirmation', async ({ page }) => {
  const hub = await openPage(page, {
    visibility: 'link',
    links: [
      link(3, 'Khách A', { useCount: 2, lastUsedAt: '2026-12-02T03:04:00.000Z' }),
      link(2, '', { expiresAt: inDays(-1) }),
      link(1, 'Khách cũ', { revokedAt: inDays(-2) }),
    ],
  })
  const active = section(page).getByRole('list', { name: 'Link còn hạn' })
  await expect(active.getByRole('listitem')).toHaveCount(1)
  await expect(active).toContainText(
    /Còn hạn tới \d{2}\/\d{2}\/\d{4} \d{2}:\d{2} · đã dùng 2 lần, lần cuối 02\/12\/2026/,
  )
  await section(page).getByText('Link đã hết hạn hoặc thu hồi (2)').click()
  const ended = section(page).getByRole('list', { name: 'Link đã hết hạn hoặc thu hồi' })
  await expect(ended.getByRole('listitem').nth(0)).toContainText(/Link không đặt tên\s*Hết hạn .* · chưa dùng lần nào/)
  await expect(ended.getByRole('listitem').nth(1)).toContainText(/Khách cũ\s*Đã thu hồi/)

  await active.getByRole('button', { name: 'Thu hồi Khách A' }).click()
  const dialog = page.getByRole('dialog', { name: 'Thu hồi “Khách A”?' })
  await expect(dialog).toContainText('kể cả với người đã mở trước đó')
  await expectTouchable(
    dialog.getByRole('button', { name: 'Huỷ' }),
    dialog.getByRole('button', { name: 'Thu hồi', exact: true }),
  )
  await dialog.getByRole('button', { name: 'Huỷ' }).click()
  await expect(dialog).toBeHidden()
  expect(hub.calls).toEqual([])
  await active.getByRole('button', { name: 'Thu hồi Khách A' }).click()
  await dialog.getByRole('button', { name: 'Thu hồi', exact: true }).click()
  await expect(section(page).getByText('Không có link nào còn hạn.')).toBeVisible()
  await expect(page.locator(':focus')).toHaveText('Không có link nào còn hạn.')
  await expect(ended.getByRole('listitem')).toHaveCount(3)
  await expect(section(page).getByRole('status').filter({ hasText: 'Đã thu hồi Khách A.' })).toHaveCount(1)
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['DELETE /links/3'])
})

test('stops saying that a link was revoked once something else is done', async ({ page }) => {
  await openPage(page, { visibility: 'link', links: [link(2, 'Khách A'), link(1, 'Khách B')] })
  const active = section(page).getByRole('list', { name: 'Link còn hạn' })
  const notice = section(page).getByRole('status').filter({ hasText: 'Đã thu hồi Khách' })
  const revoke = async (name: string) => {
    await active.getByRole('button', { name: `Thu hồi ${name}` }).click()
    const dialog = page.getByRole('dialog', { name: new RegExp(`^Thu hồi “${name}`) })
    await dialog.getByRole('button', { name: 'Thu hồi', exact: true }).click()
    await expect(dialog).toBeHidden()
  }
  await revoke('Khách A')
  await expect(notice).toHaveText('Đã thu hồi Khách A.')
  await active.getByRole('button', { name: 'Thu hồi Khách B' }).click()
  await expect(notice).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: 'Huỷ' }).click()

  await revoke('Khách B')
  await expect(notice).toHaveText('Đã thu hồi Khách B.')
  await section(page).getByRole('button', { name: 'Tạo link' }).click()
  await expect(section(page).getByText('Link đã tạo')).toBeVisible()
  await expect(notice).toHaveCount(0)

  await revoke('Link không đặt tên')
  const unnamed = section(page)
    .getByRole('status')
    .filter({ hasText: /^Đã thu hồi Link không đặt tên, hết hạn \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\.$/ })
  await expect(unnamed).toHaveCount(1)
  await chooseLevel(page, 'Riêng tư')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')
  await expect(unnamed).toHaveCount(0)
})

test('tells that links do not work at another level', async ({ page }) => {
  await openPage(page, { visibility: 'private', links: [link(1, 'Khách A')] })
  await expect(section(page).getByText('Trang không ở mức Link chia sẻ nên link không mở được trang.')).toBeVisible()
  await expect(section(page).getByRole('button', { name: 'Tạo link' })).toHaveCount(0)
})

test('takes a page down after explaining the effect, and puts it back', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'link', links: [link(1, 'Khách A')] })
  await section(page).getByRole('button', { name: 'Gỡ trang' }).click()
  const dialog = page.getByRole('dialog', { name: 'Gỡ trang “Cài đặt máy chủ”?' })
  await expect(dialog).toContainText('kể cả bạn')
  await expect(dialog).not.toContainText(/deploy/i)
  await expect(dialog).toContainText('Mật khẩu của trang bị xoá, mọi link chia sẻ bị thu hồi')
  await dialog.getByRole('button', { name: 'Huỷ' }).click()
  await expect(section(page).getByRole('button', { name: 'Gỡ trang' })).toBeFocused()
  expect(hub.calls).toEqual([])

  await section(page).getByRole('button', { name: 'Gỡ trang' }).click()
  await dialog.getByRole('button', { name: 'Gỡ trang' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Đã gỡ')
  await expect(section(page).getByText('Trang đã được gỡ')).toBeVisible()
  await expect(section(page).getByText('Đổi mức truy cập')).toHaveCount(0)
  await expect(page.locator(':focus')).toContainText('Trang đã được gỡ')

  await section(page).getByRole('button', { name: 'Đặt trang trở lại' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')
  await expect(page.locator(':focus')).toContainText('Đổi mức truy cập')
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['POST /take-down', 'POST /put-back'])
})

test('explains an error and keeps what the owner typed', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'link' })
  hub.failNext = { status: 503, code: 'gate_not_configured' }
  const label = section(page).getByRole('textbox', { name: 'Gửi cho ai (tuỳ chọn)' })
  await label.fill('Khách A')
  await section(page).getByRole('button', { name: 'Tạo link' }).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'Máy chủ' })).toHaveText(
    'Máy chủ chưa được cấu hình phần quyền truy cập.',
  )
  await expect(label).toHaveValue('Khách A')

  const create = section(page).getByRole('button', { name: 'Tạo link' })
  hub.failNext = { status: 401, code: 'unauthorized' }
  await create.click()
  await expect(section(page).getByText('Phiên đăng nhập đã hết hạn. Mở lại docs-hub để đăng nhập lại.')).toBeVisible()
  await page.route('**/api/pages/cai-dat/links', (route) => route.abort('internetdisconnected'))
  await create.click()
  // No answer: the link may exist. The list read again has none, which is what the hub has now.
  await expect(section(page).getByRole('alert').filter({ hasText: 'không rõ' })).toHaveText(
    'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ link đã được tạo chưa. Lúc kiểm tra lại, hub chưa có thay đổi này.',
  )
  await expect(label).toHaveValue('Khách A')
})

test('a change whose answer was lost shows what the hub has now and never claims it failed', async ({ page }) => {
  const hub = await openPage(page)
  await chooseLevel(page, 'Link chia sẻ')
  hub.loseNext = true
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Link chia sẻ')
  await expect(section(page).getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0)
  await expect(section(page).locator('summary').filter({ hasText: 'Đổi mức truy cập' })).toBeFocused()

  hub.loseNext = true
  await section(page).getByRole('button', { name: 'Gỡ trang' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Gỡ trang' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Đã gỡ')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.locator(':focus')).toContainText('Trang đã được gỡ')
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['PUT /access', 'POST /take-down'])
})

test('a link made while its answer was lost is named, so that it can be revoked', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'link', links: [link(1, 'Khách cũ')] })
  await section(page).getByRole('textbox', { name: 'Gửi cho ai (tuỳ chọn)' }).fill('Khách A')
  hub.loseNext = true
  await section(page).getByRole('button', { name: 'Tạo link' }).click()
  const warning = section(page).getByRole('alert').filter({ hasText: 'đã được tạo' })
  await expect(warning).toHaveText(
    '“Khách A” đã được tạo nhưng địa chỉ chưa hiện ra vì mất kết nối hoặc hub gặp lỗi trước khi trả lời. Không ai có địa chỉ đó: hãy thu hồi link này ở danh sách bên dưới rồi tạo link mới.',
  )
  await expect(page.getByText(SHARE_URL)).toHaveCount(0)
  const active = section(page).getByRole('list', { name: 'Link còn hạn' })
  await active.getByRole('button', { name: 'Thu hồi Khách A' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Thu hồi', exact: true }).click()
  await expect(active.getByRole('listitem')).toHaveCount(1)
  await expect(warning).toHaveCount(0)
})

test('a password set while its answer was lost has to be set again', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'password', hasPassword: true })
  hub.loseNext = true
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'mật khẩu' })).toHaveText(
    'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ trang đã có mật khẩu mới chưa. Nếu đã có, chưa ai biết mật khẩu đó: hãy đặt mật khẩu lại.',
  )
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  await expect(section(page).getByRole('group', { name: 'Mật khẩu của trang' })).toContainText(PASSWORD)
  await expect(section(page).getByRole('alert').filter({ hasText: 'mật khẩu' })).toHaveCount(0)
})

test('closing the dialog while the change runs keeps it: no second request, the outcome shows by the button', async ({
  page,
}) => {
  const hub = await openPage(page, { visibility: 'link' })
  let release = () => {}
  hub.holdNext = new Promise((resolve) => {
    release = resolve
  })
  hub.failNext = { status: 503, code: 'gate_not_configured' }
  const open = section(page).getByRole('button', { name: 'Gỡ trang' })
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Gỡ trang “Cài đặt máy chủ”?' })
  await dialog.getByRole('button', { name: 'Gỡ trang' }).click()
  await expect(dialog.getByRole('button', { name: 'Đang gỡ…' })).toBeDisabled()
  // Closing does not stop it, and the dialog says so.
  await expect(dialog.getByRole('button', { name: 'Huỷ' })).toHaveCount(0)
  await expect(dialog.getByRole('status')).toHaveText(
    'Đóng hộp thoại không dừng việc đang làm; kết quả sẽ hiện trên màn hình.',
  )
  await dialog.getByRole('button', { name: 'Đóng' }).click()
  await expect(dialog).toBeHidden()

  const running = section(page).getByRole('button', { name: 'Đang gỡ…' })
  await expect(running).toBeFocused()
  await expect(running).toHaveAttribute('aria-disabled', 'true')
  await running.click({ force: true })
  await expect(dialog).toBeHidden()
  release()
  await expect(section(page).getByRole('alert').filter({ hasText: 'Máy chủ' })).toHaveText(
    'Máy chủ chưa được cấu hình phần quyền truy cập.',
  )
  await expect(level(page)).toHaveText('Mức truy cập: Link chia sẻ')
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['POST /take-down'])
})

test('offers a retry when the access rule cannot load', async ({ page }) => {
  await openPage(page)
  let fail = true
  await page.route('**/api/pages/cai-dat/access', (route) =>
    fail ? route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } }) : route.fallback(),
  )
  await page.reload()
  await expect(section(page).getByRole('alert')).toHaveText('Không tải được quyền truy cập. Vui lòng thử lại.')
  fail = false
  await section(page).getByRole('button', { name: 'Thử lại' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')
})

test.describe('sign-in that returns to a page', () => {
  const NEXT = '/go/cai-dat?to=%2Fa%2520b.html'
  const signedOut = (route: Route) => route.fulfill({ status: 401, json: { error: { code: 'unauthorized' } } })

  test('hands the page address to the sign-in', async ({ page }) => {
    await page.route('**/api/me', signedOut)
    let body: unknown
    await page.route('**/api/auth/sign-in/social', (route) => {
      body = route.request().postDataJSON()
      return route.fulfill({ status: 503, json: { error: { code: 'auth_not_configured' } } })
    })
    await page.goto(`/login?${new URLSearchParams({ next: NEXT, error: 'access_denied' })}`)
    await expect(page.getByText('Trang bạn vừa mở chỉ dành cho chủ sở hữu.')).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('Bạn đã huỷ đăng nhập trên GitHub.')
    await page.getByRole('button', { name: 'Đăng nhập bằng GitHub' }).click()
    await expect(page.getByRole('alert')).toHaveText('Máy chủ chưa được cấu hình đăng nhập.')
    expect(body).toEqual({
      provider: 'github',
      callbackURL: NEXT,
      errorCallbackURL: `/login?${new URLSearchParams({ next: NEXT })}`,
    })
  })

  test('drops an address that is not a page of the hub', async ({ page }) => {
    await page.route('**/api/me', signedOut)
    let body: unknown
    await page.route('**/api/auth/sign-in/social', (route) => {
      body = route.request().postDataJSON()
      return route.fulfill({ status: 503, json: { error: { code: 'auth_not_configured' } } })
    })
    for (const next of ['https://evil.test/', '//evil.test/go/a', '/go/../settings', '/settings', 'javascript:1']) {
      body = undefined
      await page.goto(`/login?${new URLSearchParams({ next })}`)
      await page.getByRole('button', { name: 'Đăng nhập bằng GitHub' }).click()
      await expect(page.getByRole('alert')).toHaveText('Máy chủ chưa được cấu hình đăng nhập.')
      expect(body).toEqual({ provider: 'github', callbackURL: '/', errorCallbackURL: '/login' })
    }
  })

  test('goes straight to the page when the owner is already signed in', async ({ page }) => {
    await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
    await page.route('**/go/cai-dat?*', (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Trang</title>' }),
    )
    await page.goto(`/login?${new URLSearchParams({ next: NEXT })}`)
    await page.waitForURL(`**${NEXT}`)
    await expect(page).toHaveTitle('Trang')
  })

  test('an address without a page says so and leads back to the hub', async ({ page }) => {
    await page.route('**/api/me', signedOut)
    // Answered by the Worker itself, not by the SPA.
    await page.goto('/go/Sai_Slug')
    await expect(page.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeVisible()
    await page.getByRole('link', { name: 'Về danh mục' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })
})

/** 320 px wide with the text twice as large (WCAG 1.4.4 and 1.4.10): nothing may scroll sideways. */
async function makeNarrow(page: Page): Promise<() => Promise<boolean>> {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  return () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
}

test('tells two links without a name apart by their expiry', async ({ page }) => {
  await openPage(page, {
    visibility: 'link',
    links: [link(2, '', { expiresAt: inDays(3) }), link(1, '', { expiresAt: inDays(6) })],
  })
  const buttons = section(page)
    .getByRole('list', { name: 'Link còn hạn' })
    .getByRole('button', { name: /^Thu hồi Link không đặt tên, hết hạn \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/ })
  await expect(buttons).toHaveCount(2)
  const names = await buttons.evaluateAll((all) => all.map((button) => button.getAttribute('aria-label')))
  expect(new Set(names).size).toBe(2)
  await buttons.nth(1).click()
  await expect(page.getByRole('dialog')).toHaveAccessibleName(`Thu hồi “${names[1]?.slice('Thu hồi '.length)}”?`)
})

test('sends nothing without a network and says so', async ({ page, context }) => {
  const hub = await openPage(page, { visibility: 'link' })
  await context.setOffline(true)
  await section(page).getByRole('button', { name: 'Tạo link' }).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'chưa gửi' })).toHaveText(
    'Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.',
  )
  await chooseLevel(page, 'Riêng tư')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'chưa gửi' })).toHaveCount(2)
  expect(hub.calls).toEqual([])
  await context.setOffline(false)
})

test('marks the rule as not checked when the answer and the read after it are lost, and checks again', async ({
  page,
}) => {
  const hub = await openPage(page, { visibility: 'link' })
  Object.assign(hub, { loseNext: true, failReads: true })
  await chooseLevel(page, 'Riêng tư')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'không rõ' })).toContainText(
    'Chưa kiểm tra lại được với hub: khi có mạng, bấm “Kiểm tra lại” để xem hub đang có gì trước khi thử lại.',
  )
  const stale = section(page).getByRole('status').filter({ hasText: 'có thể đã cũ' })
  await expect(stale).toContainText('Chưa kiểm tra lại được với hub: mức truy cập và link dưới đây có thể đã cũ.')
  await expectTouchable(stale.getByRole('button', { name: 'Kiểm tra lại' }))
  hub.failReads = false
  await stale.getByRole('button', { name: 'Kiểm tra lại' }).click()
  await expect(level(page)).toHaveText('Mức truy cập: Riêng tư')
  await expect(stale).toHaveCount(0)
  // Read again: the error no longer points to a button that is gone.
  await expect(section(page).getByRole('alert').filter({ hasText: 'không rõ' })).toHaveText(
    'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ mức truy cập đã đổi chưa. Hub đã được đọc lại sau đó: xem mục này trước khi thử lại.',
  )
})

test('keeps an error of the level in sight when the choices are closed', async ({ page }) => {
  const hub = await openPage(page, { visibility: 'link' })
  hub.failNext = { status: 503, code: 'gate_not_configured' }
  await chooseLevel(page, 'Riêng tư')
  await section(page).getByRole('button', { name: 'Áp dụng' }).click()
  const alert = section(page).getByRole('alert').filter({ hasText: 'Máy chủ' })
  await expect(alert).toBeVisible()
  const choices = section(page).locator('details').filter({ hasText: 'Đổi mức truy cập' })
  await section(page).getByText('Đổi mức truy cập').click()
  await expect(choices).not.toHaveAttribute('open')
  await expect(alert).toBeVisible()
})

test('asks before leaving while a password is being made', async ({ page }) => {
  const hub = await openPage(page)
  await chooseLevel(page, 'Mật khẩu')
  let release = () => {}
  hub.holdNext = new Promise((resolve) => {
    release = resolve
  })
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  await page.getByRole('link', { name: 'Danh mục' }).click()
  const ask = page.getByRole('dialog', { name: 'Rời đi lúc đang tạo?' })
  await expect(ask).toContainText('người xem không vào được')
  await ask.getByRole('button', { name: 'Huỷ' }).click()
  await expect(page).toHaveURL(/\/pages\/cai-dat$/)
  release()
  await expect(section(page).getByRole('group', { name: 'Mật khẩu của trang' })).toContainText(PASSWORD)

  await section(page).getByRole('button', { name: 'Đã lưu, ẩn đi' }).click()
  hub.holdNext = new Promise(() => {})
  await section(page).getByRole('button', { name: 'Tạo mật khẩu ngẫu nhiên' }).click()
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await ask.getByRole('button', { name: 'Vẫn rời đi' }).click()
  await expect(page).toHaveURL(/\/$/)
  // That request was given up: it holds nobody back any more.
  await page.getByRole('link', { name: 'Cài đặt', exact: true }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(ask).toHaveCount(0)
})

test('does not leave the hub to open a page without a network', async ({ page, context }) => {
  await openPage(page, { visibility: 'link' })
  await context.setOffline(true)
  await page.getByRole('link', { name: 'Mở trang' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'mở trang cần có mạng' })).toHaveText(
    'Không có kết nối mạng nên chưa mở được trang: mở trang cần có mạng.',
  )
  await expect(page).toHaveURL(/\/pages\/cai-dat$/)
  await context.setOffline(false)
})

test('"Danh mục" goes back to the catalog with its search and filters', async ({ page }) => {
  await openPage(page)
  await page.goto('/?q=cai+dat&type=runbook')
  await page.getByRole('link', { name: 'Quản lý Cài đặt máy chủ' }).click()
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toHaveValue('cai dat')
  await expect(page).toHaveURL(/type=runbook/)
})

test('fits 320 px with text twice as large, dialog included', async ({ page }) => {
  await openPage(page, {
    visibility: 'link',
    hasPassword: true,
    links: [link(2, 'Khách hàng có tên khá dài ở đây'), link(1, '')],
  })
  const fits = await makeNarrow(page)
  expect(await fits()).toBe(true)
  await section(page).getByRole('button', { name: 'Gỡ trang' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  expect(await fits()).toBe(true)
  // Too narrow for two buttons side by side: one goes under the other.
  const cancel = await dialog.getByRole('button', { name: 'Huỷ' }).boundingBox()
  const confirm = await dialog.getByRole('button', { name: 'Gỡ trang' }).boundingBox()
  expect(confirm?.y ?? 0).toBeGreaterThan((cancel?.y ?? 0) + (cancel?.height ?? 0) - 1)
})
