import { expect, type Page, test } from '@playwright/test'

// Version history, comparison and restore (T4.3, T4.4, T4.5). The hub API is mocked with page.route and invented data;
// the mock keeps the contract of packages/shared/src/versions.ts.

// Far away from Vietnam: every time on the screen is Vietnamese time all the same.
test.use({ timezoneId: 'America/New_York' })

const SLUG = 'cai-dat'
const ENTRY = {
  slug: SLUG,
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

/** Invented commit names. */
const sha = (letter: string) => `${letter}0`.repeat(20)
const V1 = sha('a')
const V2 = sha('b')
const V3 = sha('c')
const V4 = sha('d')

interface Version {
  commit: string
  message: string
  createdAt: string
  source: string
  deployStatus: string | null
  current: boolean
}

const version = (commit: string, message: string, createdAt: string, fields: Partial<Version> = {}): Version => ({
  commit,
  message,
  createdAt,
  source: 'push',
  deployStatus: 'live',
  current: false,
  ...fields,
})
const NEWEST = version(V3, `publish(${SLUG}): Sửa cổng dịch vụ`, '2026-12-10T16:30:00.000Z', {
  source: 'hub',
  current: true,
})
const MIDDLE = version(V2, 'Thêm bước sao lưu', '2026-12-05T01:05:00.000Z')
const OLDEST = version(V1, 'Bản nhập đầu tiên', '2026-11-20T10:00:00.000Z', { source: 'import', deployStatus: null })
const VERSIONS = [NEWEST, MIDDLE, OLDEST]
/** Nine versions before those. */
const OLDER = Array.from({ length: 9 }, (_, index) =>
  version(`${index}f`.repeat(20), `Bản cũ ${index}`, `2026-11-0${9 - index}T10:00:00.000Z`),
)
/** A history that the screen does not show at once: twelve versions, and one more to load. */
const LONG_LISTS = [[...VERSIONS, ...OLDER], [version(V4, 'Bản đầu', '2026-10-01T10:00:00.000Z')]]

type Files = Record<string, string | Buffer>
/** What the mocked API answers; a test changes it while the screen is open. */
interface Api {
  /** Pages of the version list. */
  lists: Version[][]
  /** Files of `pages/<slug>` by commit. */
  files: Record<string, Files>
  listRequests: number
  blobRequests: string[]
}

const error = (status: number, code: string) => ({ status, json: { error: { code, message: code } } })

async function mockApi(page: Page, options: Partial<Pick<Api, 'lists' | 'files'>> = {}, entry = ENTRY): Promise<Api> {
  const api: Api = { lists: [VERSIONS], files: {}, listRequests: 0, blobRequests: [], ...options }
  // A blob is named after its content, as in Git: equal files of two versions have the same name.
  const names = new Map<string, string>()
  const blobs = new Map<string, Buffer>()
  const blobName = (content: string | Buffer) => {
    const bytes = Buffer.from(content)
    const key = bytes.toString('latin1')
    const name = names.get(key) ?? `e${names.size.toString(16).padStart(39, '0')}`
    names.set(key, name)
    blobs.set(name, bytes)
    return name
  }
  await page.route('**/api/**', (route) => route.fulfill(error(404, 'not_found')))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [entry] } }))
  await page.route(`**/api/pages/${SLUG}/versions?*`, (route) => {
    api.listRequests++
    const number = Number(new URL(route.request().url()).searchParams.get('page'))
    const versions = api.lists[number - 1] ?? []
    return route.fulfill({ json: { versions, nextPage: number < api.lists.length ? number + 1 : null } })
  })
  await page.route(`**/api/pages/${SLUG}/versions/*/files`, (route) => {
    const commit = new URL(route.request().url()).pathname.split('/').at(-2) ?? ''
    const files = api.files[commit]
    if (!files) return route.fulfill(error(404, 'version_not_found'))
    const tree = Object.entries(files).map(([path, content]) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: blobName(content),
      size: Buffer.byteLength(content),
    }))
    return route.fulfill({
      json: { sha: commit, truncated: false, tree: [{ path: 'site', type: 'tree', sha: commit }, ...tree] },
    })
  })
  await page.route('**/api/blobs/*', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1) ?? ''
    api.blobRequests.push(name)
    const body = blobs.get(name)
    if (!body) return route.fulfill(error(404, 'not_found'))
    return route.fulfill({
      body,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' },
    })
  })
  return api
}

const history = (page: Page) => page.getByRole('region', { name: 'Phiên bản' })
const rows = (page: Page) => history(page).getByRole('listitem')
const compareLink = (page: Page, index: number) =>
  rows(page)
    .nth(index)
    .getByRole('link', { name: /^So sánh với bản/ })
const restoreButton = (page: Page, index: number) =>
  rows(page)
    .nth(index)
    .getByRole('button', { name: /^Khôi phục/ })
const moreButton = (page: Page) => history(page).getByRole('button', { name: 'Xem thêm phiên bản cũ' })

const error409 = (code: string, more: object = {}) => ({
  status: 409,
  json: { error: { code, message: 'x', ...more } },
})

const compareUrl = (from: string, to: string) => `/pages/${SLUG}/compare?from=${from}&to=${to}`
const files = (page: Page) => page.getByRole('region', { name: /^File khác nhau/ })
const file = (page: Page, name: string) => files(page).getByRole('button', { name })
const diffOf = (page: Page, name: string) => page.getByRole('region', { name: `Khác biệt của ${name}` })

async function expectNoSideScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
}

test.describe('version list', () => {
  test('shows every version of a page with three commits', async ({ page }) => {
    await mockApi(page)
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page)).toHaveCount(3)
    await expect(rows(page).nth(0)).toContainText('Sửa cổng dịch vụ')
    await expect(rows(page).nth(0)).toContainText('10/12/2026 23:30 · Đăng từ hub')
    await expect(rows(page).nth(0)).toContainText('Đang chạy')
    await expect(rows(page).nth(0)).toContainText('Mới nhất')
    // The prefix of the hub's commit messages is for GitHub, not for the owner.
    await expect(history(page)).not.toContainText('publish(')
    await expect(compareLink(page, 0)).toHaveAccessibleName('So sánh với bản trước: Sửa cổng dịch vụ, 10/12/2026 23:30')
    await expect(rows(page).nth(1)).toContainText('05/12/2026 08:05 · Push từ máy tính')
    await expect(rows(page).nth(1)).toContainText('Đã từng chạy')
    await expect(rows(page).nth(1)).not.toContainText('Đang chạy')
    await expect(rows(page).nth(2)).toContainText('20/11/2026 17:00 · Nhập từ trang cũ')
    // The newest version cannot be restored and the first one has nothing before it.
    await expect(restoreButton(page, 0)).toHaveCount(0)
    await expect(compareLink(page, 2)).toHaveCount(0)
    await expect(history(page).getByRole('button', { name: /Xem thêm/ })).toHaveCount(0)
  })

  test('loads older versions and compares across the page border', async ({ page }) => {
    const api = await mockApi(page, { lists: [[NEWEST, MIDDLE], [OLDEST]] })
    api.files = { [V1]: { 'site/a.txt': 'một' }, [V2]: { 'site/a.txt': 'hai' } }
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page)).toHaveCount(2)
    // The version before this one is not loaded yet: the compare screen looks it up.
    await compareLink(page, 1).click()
    await expect(page).toHaveURL(new RegExp(`from=${V1}&to=${V2}`))

    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page)).toHaveCount(2)
    await history(page).getByRole('button', { name: 'Xem thêm phiên bản cũ' }).click()
    await expect(rows(page)).toHaveCount(3)
    await expect(history(page).getByRole('button', { name: /Xem thêm/ })).toHaveCount(0)
  })

  test('starts with the newest versions, so that what follows stays within reach', async ({ page }) => {
    const api = await mockApi(page, { lists: LONG_LISTS })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page)).toHaveCount(5)
    // The version before the last one shown is known: comparing with it needs no other page.
    await expect(compareLink(page, 4)).toHaveAttribute('href', new RegExp(`from=${OLDER[2]?.commit}`))
    const requests = api.listRequests
    await moreButton(page).click()
    await expect(rows(page)).toHaveCount(12)
    // These were loaded already: only the next press asks for more.
    expect(api.listRequests).toBe(requests)
    await moreButton(page).click()
    await expect(rows(page)).toHaveCount(13)
    expect(api.listRequests).toBe(requests + 1)
    await expect(moreButton(page)).toHaveCount(0)
  })

  test('the keyboard goes on at the first version that was added', async ({ page }) => {
    await mockApi(page, { lists: LONG_LISTS })
    await page.goto(`/pages/${SLUG}`)
    await moreButton(page).press('Enter')
    await expect(compareLink(page, 5)).toBeFocused()
    // Loaded from the hub, and without the button that asked for it.
    await moreButton(page).press('Enter')
    await expect(rows(page)).toHaveCount(13)
    await expect(restoreButton(page, 12)).toBeFocused()
  })

  test('shows the older versions again after a look at one of them', async ({ page }) => {
    const api = await mockApi(page, { lists: LONG_LISTS })
    api.files = { [OLDER[5]?.commit ?? '']: { 'site/a.txt': 'một' }, [OLDER[4]?.commit ?? '']: { 'site/a.txt': 'hai' } }
    await page.goto(`/pages/${SLUG}`)
    await moreButton(page).click()
    await compareLink(page, 7).click()
    // Not the address alone: that changes before the list is gone.
    await expect(diffOf(page, 'a.txt')).toBeVisible()
    await page.goBack()
    await expect(rows(page)).toHaveCount(12)
  })

  test('says that the version before a failed one is still running, and nothing it does not know', async ({ page }) => {
    const api = await mockApi(page, { lists: [[{ ...NEWEST, deployStatus: 'failed' }, MIDDLE, OLDEST]] })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page).nth(0)).toContainText('Đưa lên mạng bị lỗi')
    await expect(rows(page).nth(0)).not.toContainText('Đang chạy')
    await expect(rows(page).nth(1)).toContainText('Đang chạy')
    api.lists = [[{ ...NEWEST, deployStatus: null }, MIDDLE, OLDEST]]
    await page.reload()
    await expect(rows(page).nth(0)).toContainText('Chưa rõ đã lên mạng chưa')
    await expect(history(page).getByText('Đang chạy')).toHaveCount(0)
  })

  test('marks nothing as running on a page that was taken down', async ({ page }) => {
    await mockApi(page, {}, { ...ENTRY, visibility: 'gone' })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page)).toHaveCount(3)
    await expect(history(page).getByText('Đang chạy')).toHaveCount(0)
  })

  test('follows a pending deploy until it is live, and rests while the screen is hidden', async ({ page }) => {
    await page.clock.install()
    const api = await mockApi(page, { lists: [[{ ...NEWEST, deployStatus: 'pending' }, MIDDLE, OLDEST]] })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page).nth(0)).toContainText('Đang đưa lên mạng')
    await expect(rows(page).nth(1)).toContainText('Đang chạy')

    const setVisibility = (state: 'hidden' | 'visible') =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
      }, state)
    await setVisibility('hidden')
    const whenHidden = api.listRequests
    await page.clock.runFor(60_000)
    expect(api.listRequests).toBe(whenHidden)

    await setVisibility('visible')
    await page.clock.runFor(11_000)
    await expect.poll(() => api.listRequests).toBeGreaterThan(whenHidden)
    await expect(rows(page).nth(0)).toContainText('Đang đưa lên mạng')

    api.lists = [VERSIONS]
    await page.clock.runFor(11_000)
    await expect(rows(page).nth(0)).toContainText('Đang chạy')
    await expect(history(page).getByText('Đang đưa lên mạng')).toHaveCount(0)
    const settled = api.listRequests
    await page.clock.runFor(60_000)
    expect(api.listRequests).toBe(settled)
  })

  test('stops asking about a deploy that does not end, and says so', async ({ page }) => {
    await page.clock.install()
    const api = await mockApi(page, { lists: [[{ ...NEWEST, deployStatus: 'pending' }, MIDDLE, OLDEST]] })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page).nth(0)).toContainText('Đang đưa lên mạng')
    await expect(history(page).getByRole('status')).toBeEmpty()
    await page.clock.fastForward('10:01')
    await expect(history(page).getByRole('status')).toContainText('ngừng theo dõi')
    await page.waitForTimeout(500)
    const stopped = api.listRequests
    await page.clock.runFor(60_000)
    expect(api.listRequests).toBe(stopped)
  })

  test('explains an empty history and offers a retry after an error', async ({ page }) => {
    const api = await mockApi(page, { lists: [[]] })
    await page.goto(`/pages/${SLUG}`)
    await expect(history(page).getByText('Chưa có phiên bản nào.')).toBeVisible()

    let fail = true
    await page.route(`**/api/pages/${SLUG}/versions?*`, (route) =>
      fail ? route.fulfill(error(429, 'github_busy')) : route.fallback(),
    )
    api.lists = [VERSIONS]
    await page.reload()
    await expect(history(page).getByRole('alert')).toHaveText(
      'GitHub đang giới hạn số lần gọi. Đợi vài phút rồi thử lại.',
    )
    fail = false
    await history(page).getByRole('button', { name: 'Thử lại' }).click()
    await expect(rows(page)).toHaveCount(3)
  })

  test('goes to the login screen when the session has ended', async ({ page }) => {
    await mockApi(page)
    let signedIn = true
    await page.route('**/api/me', (route) => (signedIn ? route.fallback() : route.fulfill(error(401, 'unauthorized'))))
    await page.route(`**/api/pages/${SLUG}/versions?*`, (route) => {
      signedIn = false
      return route.fulfill(error(401, 'unauthorized'))
    })
    await page.goto(`/pages/${SLUG}`)
    await expect(page).toHaveURL(/\/login$/)
  })

  test('shows commit messages as text, wraps long ones, and has large touch targets', async ({ page }) => {
    const message = `<img src=x onerror="window.__xss=1"> ${'rat-dai-khong-khoang-trang'.repeat(5)}`
    await mockApi(page, { lists: [[NEWEST, { ...MIDDLE, message }]] })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page).nth(1)).toContainText('<img src=x onerror="window.__xss=1">')
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined()
    await expectNoSideScroll(page)
    for (const control of [compareLink(page, 0), restoreButton(page, 1)]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
  })
})

test.describe('comparison', () => {
  const html = (port: string, extra = '') =>
    `<!doctype html><html><body><h1>Cài đặt</h1><p>Cổng <b>${port}</b></p>${extra}<p>Hết</p></body></html>`
  const FILES: Record<string, Files> = {
    [V2]: {
      'page.json': '{ "title": "Cài đặt máy chủ" }',
      'site/index.html': html('8080'),
      'site/css/site.css': 'p { color: red }',
      'site/cu.js': 'run()',
      'site/font.woff2': Buffer.from([0, 1, 2]),
    },
    [V3]: {
      'page.json': '{ "title": "Cài đặt máy chủ" }',
      'site/index.html': html('9090', '<ul><li>Bước mới</li></ul>'),
      'site/css/site.css': 'p { color: red }',
      'site/moi.js': 'start()\nstop()',
      'site/font.woff2': Buffer.from([0, 1, 2, 3]),
    },
  }

  test('opens from the list and shows the files and lines that differ', async ({ page }) => {
    await mockApi(page, { files: FILES })
    await page.goto(`/pages/${SLUG}`)
    await compareLink(page, 0).click()
    await expect(page).toHaveURL(new RegExp(`/compare\\?from=${V2}&to=${V3}$`))
    await expect(page.getByRole('heading', { level: 1, name: 'So sánh phiên bản' })).toBeVisible()
    await expect(page.getByLabel('Bản cũ')).toHaveValue(V2)
    await expect(page.getByLabel('Bản mới')).toHaveValue(V3)

    const items = files(page).getByRole('listitem')
    await expect(files(page).getByRole('heading', { level: 2 })).toHaveText('File khác nhau (4)')
    await expect(items).toHaveCount(4)
    await expect(files(page)).not.toContainText('site.css')
    await expect(files(page)).not.toContainText('page.json')
    await expect(items.filter({ hasText: 'font.woff2' })).toContainText('Đã sửa · 3 B → 4 B')
    await expect(items.filter({ hasText: 'font.woff2' })).toContainText('File nhị phân')
    await expect(file(page, 'cu.js')).toContainText('Đã xoá · 5 B')

    await file(page, 'index.html').click()
    const diff = diffOf(page, 'index.html')
    await expect(files(page).getByText('Thêm 4 dòng, bớt 1 dòng.')).toBeVisible()
    await expect(diff.getByRole('row').filter({ hasText: '8080' })).toContainText('-')
    await expect(diff.locator('del')).toHaveText('8080')
    await expect(diff.locator('ins').first()).toHaveText('9090')
    const added = diff.getByRole('row').filter({ hasText: 'Bước mới' })
    await expect(added).toContainText('<li>Bước mới</li>')
    // The file is one long line: the numbers count the lines as they are shown.
    await expect(files(page).getByText('Dòng dài đã được ngắt ra cho dễ đọc')).toBeVisible()
    await expect(added.locator('.line-num2')).toHaveText('7')

    await file(page, 'moi.js').click()
    await expect(diffOf(page, 'moi.js').getByRole('row').filter({ hasText: 'stop()' })).toContainText('+')
    await expectNoSideScroll(page)

    // The address is enough to come back to the same comparison.
    await page.reload()
    await expect(items).toHaveCount(4)
    await page.getByRole('link', { name: 'Cài đặt máy chủ' }).click()
    await expect(page).toHaveURL(new RegExp(`/pages/${SLUG}$`))
  })

  test('lets the owner pick two other versions, with the keyboard too', async ({ page }) => {
    await mockApi(page, { files: { ...FILES, [V1]: { 'site/index.html': html('7070') } } })
    await page.goto(`/pages/${SLUG}/compare`)
    // Nothing chosen: the newest version against the one before it.
    await expect(page).toHaveURL(new RegExp(`from=${V2}&to=${V3}`))
    await page.getByLabel('Bản cũ').selectOption({ label: '20/11/2026 17:00 · Bản nhập đầu tiên' })
    await expect(page).toHaveURL(new RegExp(`from=${V1}&to=${V3}`))
    const button = file(page, 'index.html')
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(diffOf(page, 'index.html').locator('del').first()).toHaveText('7070')
    for (const control of [page.getByLabel('Bản cũ'), page.getByLabel('Bản mới'), button]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    // The wrong way round: the screen says so and can turn it.
    await page.getByLabel('Bản mới').selectOption({ label: '20/11/2026 17:00 · Bản nhập đầu tiên' })
    await page.getByLabel('Bản cũ').selectOption({ label: '10/12/2026 23:30 · Sửa cổng dịch vụ' })
    await page.getByRole('button', { name: 'Đổi chỗ hai bản' }).click()
    await expect(page).toHaveURL(new RegExp(`from=${V1}&to=${V3}`))
    await expect(page.getByRole('button', { name: 'Đổi chỗ hai bản' })).toHaveCount(0)
  })

  test('tells two versions of the same minute apart', async ({ page }) => {
    const minute = '2026-12-10T16:30:00.000Z'
    const title = 'Cài đặt máy chủ và các bước kiểm tra sau khi cài xong'
    const twin = version(V4, `publish(${SLUG}): ${title}`, minute, { source: 'hub' })
    const first = { ...twin, commit: V3, current: true }
    await mockApi(page, {
      lists: [[first, twin, version(V2, `meta(${SLUG}): ${title}`, minute, { source: 'hub' })]],
      files: { [V2]: { 'site/a.txt': 'a' }, [V3]: { 'site/a.txt': 'b' }, [V4]: { 'site/a.txt': 'c' } },
    })
    await page.goto(compareUrl(V4, V3))
    const from = page.getByLabel('Bản cũ')
    await expect(from.getByRole('option')).toHaveText([
      `10/12/2026 23:30 · c0c0c0c · ${title}`,
      `10/12/2026 23:30 · d0d0d0d · ${title}`,
      `10/12/2026 23:30 · Sửa thông tin: ${title}`,
    ])
    // A phone cuts the text of the select off: what was chosen stands in full under it.
    await expect(from).toHaveAccessibleDescription(`${title} 10/12/2026 23:30 · Đăng từ hub · d0d0d0d`)
    await expect(page.getByLabel('Bản mới')).toHaveAccessibleDescription(/· c0c0c0c$/)
    await from.selectOption(V2)
    await expect(from).toHaveAccessibleDescription(`${title} 10/12/2026 23:30 · Sửa thông tin · b0b0b0b`)
    await expect(page.getByText('10/12/2026 23:30 · Sửa thông tin · b0b0b0b')).toBeVisible()
    await expectNoSideScroll(page)
  })

  test('looks up the version before one that is not loaded yet', async ({ page }) => {
    const old = { [V1]: { 'site/index.html': html('7070') } }
    await mockApi(page, { lists: [[NEWEST], [MIDDLE], [OLDEST]], files: { ...FILES, ...old } })
    await page.goto(`/pages/${SLUG}/compare?to=${V2}`)
    await expect(page).toHaveURL(new RegExp(`from=${V1}&to=${V2}`))
    await expect(files(page).getByRole('listitem').first()).toBeVisible()
  })

  test('tells the first version from one that the page never had', async ({ page }) => {
    await mockApi(page, { lists: [[NEWEST, MIDDLE], [OLDEST]], files: { [V1]: {} } })
    const later: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/versions?page=2')) later.push(request.url())
    })
    await page.goto(`/pages/${SLUG}/compare?to=${V4}`)
    await expect(page.getByText('Không có phiên bản này trong lịch sử của trang.')).toBeVisible()
    // The hub was asked for that version: the rest of a long history is not loaded to find out.
    expect(later).toEqual([])
    await page.goto(`/pages/${SLUG}/compare?to=${V1}`)
    await expect(page.getByText('Đây là phiên bản đầu tiên')).toBeVisible()
    expect(later).toHaveLength(1)
  })

  test('opens an address with a broken commit as the default comparison', async ({ page }) => {
    await mockApi(page, { files: FILES })
    await page.goto(`/pages/${SLUG}/compare?from=../../me&to=${V3}`)
    await expect(page).toHaveURL(new RegExp(`from=${V2}&to=${V3}`))
    await expect(files(page).getByRole('listitem')).toHaveCount(4)
  })

  test('shows markup in file names and content as text', async ({ page }) => {
    const hostile = '</div></td></table><img src=x onerror="window.__xss=1"><script>window.__xss=1</script>'
    const path = 'site/<img src=x onerror=window.__xss=1>.html'
    await mockApi(page, {
      files: {
        [V2]: { [path]: `<p>a</p>\n${hostile}\n<svg onload="window.__xss=1">` },
        [V3]: { [path]: `<p>b</p>\n${hostile}\n<svg onload="window.__xss=2">` },
      },
    })
    await page.goto(compareUrl(V2, V3))
    // The only file that differs is open already.
    const diff = diffOf(page, '<img src=x onerror=window.__xss=1>.html')
    await expect(diff.getByRole('row').filter({ hasText: '<script>window.__xss=1</script>' }).first()).toBeVisible()
    await expect(diff.getByText('<p>a</p>')).toBeVisible()
    expect(await page.locator('main img, main script, main svg[onload]').count()).toBe(0)
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined()
  })

  test('says so when only line endings differ, or when a file is not text', async ({ page }) => {
    await mockApi(page, {
      files: {
        [V2]: { 'site/a.txt': 'một\r\nhai\r\n', 'site/b.txt': Buffer.from([0xc3, 0x28]) },
        [V3]: { 'site/a.txt': 'một\nhai\n', 'site/b.txt': Buffer.from([0xc3, 0x29]) },
      },
    })
    await page.goto(compareUrl(V2, V3))
    await file(page, 'a.txt').click()
    await expect(files(page)).toContainText(
      'Chữ trong hai bản giống nhau. 2 dòng chỉ khác ký tự xuống dòng (CRLF/LF) hoặc chỗ ngắt dòng.',
    )
    await file(page, 'b.txt').click()
    await expect(files(page).getByRole('alert')).toContainText('File không phải văn bản UTF-8')
  })

  test('shows raster pictures side by side and SVG only as text', async ({ page }) => {
    // A 1×1 transparent PNG.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const svg = (text: string) => `<svg xmlns="http://www.w3.org/2000/svg"><text>${text}</text></svg>`
    await mockApi(page, {
      files: {
        [V2]: { 'site/a.png': Buffer.from(png, 'base64'), 'site/b.svg': svg('cũ') },
        [V3]: { 'site/a.png': Buffer.from('không phải ảnh'), 'site/b.svg': svg('mới') },
      },
    })
    await page.goto(compareUrl(V2, V3))
    await file(page, 'a.png').click()
    const picture = page.getByRole('img', { name: 'Bản cũ của a.png' })
    await expect(picture).toHaveAttribute('src', /^blob:/)
    await expect(picture).toHaveJSProperty('naturalWidth', 1)
    await expect(files(page)).toContainText('Trình duyệt không đọc được ảnh này.')
    await file(page, 'b.svg').click()
    await expect(diffOf(page, 'b.svg').getByRole('row').filter({ hasText: 'mới' })).toBeVisible()
    expect(await page.locator('main img').count()).toBe(1)
  })

  test('does not download a file that is too large', async ({ page }) => {
    const api = await mockApi(page)
    await page.route(`**/api/pages/${SLUG}/versions/*/files`, (route) => {
      const old = route.request().url().includes(V2)
      const entry = { path: 'site/lon.txt', type: 'blob', sha: old ? V1 : V4, size: old ? 13_000_000 : 14_000_000 }
      return route.fulfill({ json: { sha: V1, truncated: true, tree: [entry] } })
    })
    await page.goto(compareUrl(V2, V3))
    await expect(files(page).getByRole('listitem')).toContainText('File lớn hơn 12,0 MB')
    await expect(files(page).getByRole('alert')).toContainText('GitHub chỉ trả về một phần danh sách file')
    expect(api.blobRequests).toEqual([])
  })

  test('folds a rewritten file and shows more on request', async ({ page }) => {
    const text = (word: string) => Array.from({ length: 2000 }, (_, i) => `${word} ${i}`).join('\n')
    await mockApi(page, {
      files: { [V2]: { 'site/a.txt': text('cũ') }, [V3]: { 'site/a.txt': text('mới') } },
    })
    await page.goto(compareUrl(V2, V3))
    const diff = diffOf(page, 'a.txt')
    await expect(page.getByText('Mới hiện 600 trong 4.000 dòng khác nhau.')).toBeVisible()
    expect(await diff.getByRole('row').count()).toBeLessThan(620)
    await page.getByRole('button', { name: 'Hiện thêm' }).click()
    await expect(diff.getByText('mới 1999')).toBeAttached({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: 'Hiện thêm' })).toHaveCount(0)
  })

  test('stops a comparison that takes too long and offers another try', async ({ page }) => {
    await page.clock.install()
    await mockApi(page, { files: { [V2]: { 'site/a.txt': 'một' }, [V3]: { 'site/a.txt': 'hai' } } })
    // A worker that never answers.
    await page.route('**/compare.worker*', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: 'self.name' }),
    )
    const worker = page.waitForEvent('worker')
    await page.goto(compareUrl(V2, V3))
    await worker
    await page.clock.runFor(21_000)
    await expect(files(page).getByRole('alert')).toContainText('So sánh lâu quá nên hub đã dừng')
    await page.unroute('**/compare.worker*')
    await files(page).getByRole('button', { name: 'Thử lại' }).click()
    await expect(diffOf(page, 'a.txt').getByRole('row').filter({ hasText: 'hai' })).toBeVisible()
  })

  test('explains failures and tries again', async ({ page }) => {
    const api = await mockApi(page, { files: { [V2]: { 'site/a.txt': 'một' } } })
    await page.goto(compareUrl(V2, V3))
    await expect(files(page).getByRole('alert')).toHaveText(
      'Không tìm thấy danh sách file của hai phiên bản trên GitHub.',
    )
    api.files = { [V2]: { 'site/a.txt': 'một' }, [V3]: { 'site/a.txt': 'hai' } }
    let fail = true
    await page.route('**/api/blobs/*', (route) => (fail ? route.fulfill(error(429, 'github_busy')) : route.fallback()))
    await page.reload()
    await expect(files(page).getByRole('alert')).toHaveText(
      'GitHub đang giới hạn số lần gọi. Đợi vài phút rồi thử lại.',
    )
    fail = false
    await files(page).getByRole('button', { name: 'Thử lại' }).click()
    await expect(diffOf(page, 'a.txt').getByRole('row').filter({ hasText: 'hai' })).toBeVisible()
  })
})

test.describe('restore', () => {
  const confirm = (page: Page) => page.getByRole('alertdialog', { name: 'Khôi phục phiên bản này?' })

  test('makes a new version from an old one and follows its deploy', async ({ page }) => {
    await page.clock.install()
    const api = await mockApi(page)
    const bodies: unknown[] = []
    const restored = version(V4, `restore(${SLUG}): về bản bbbbbbb`, new Date().toISOString(), {
      source: 'hub',
      current: true,
      deployStatus: null,
    })
    const older = VERSIONS.map((entry) => ({ ...entry, current: false }))
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      expect(route.request().method()).toBe('POST')
      bodies.push(route.request().postDataJSON())
      api.lists = [[restored, ...older]]
      return route.fulfill({ json: { commit: V4 } })
    })
    await page.goto(`/pages/${SLUG}`)
    await expect(restoreButton(page, 1)).toHaveAccessibleName('Khôi phục: Thêm bước sao lưu, 05/12/2026 08:05')
    await restoreButton(page, 1).click()
    await expect(confirm(page)).toContainText('Thêm bước sao lưu')
    await expect(confirm(page)).toContainText('Một phiên bản mới được tạo')
    await expect(confirm(page)).toContainText('gồm mọi file và cả thông tin mô tả')
    await expect(confirm(page)).not.toContainText(/deploy|page\.json|Hub/)
    // This page is a runbook: it keeps no data.
    await expect(confirm(page)).not.toContainText('Đồng bộ')
    await expect(confirm(page)).toContainText('vài phút')
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()

    await expect(confirm(page)).toBeHidden()
    await expect(rows(page)).toHaveCount(4)
    await expect(rows(page).nth(0)).toContainText('Khôi phục về bản bbbbbbb')
    await expect(history(page).getByRole('status')).toContainText('Đang đưa lên mạng, thường mất vài phút.')
    expect(bodies).toEqual([{ commit: V2 }])

    // No deploy record yet, then pending, then live: the list keeps up by itself.
    api.lists = [[{ ...restored, deployStatus: 'pending' }, ...older]]
    await page.clock.runFor(11_000)
    await expect(rows(page).nth(0)).toContainText('Đang đưa lên mạng')
    await expect(rows(page).nth(1)).toContainText('Đang chạy')
    api.lists = [[{ ...restored, deployStatus: 'live' }, ...older]]
    await page.clock.runFor(11_000)
    await expect(rows(page).nth(0)).toContainText('Đang chạy')
    await expect(history(page).getByRole('status')).toHaveText(
      'Đã khôi phục: trang đang chạy nội dung của bản 05/12/2026 08:05.',
    )
  })

  test('keeps the version that was restored in sight, when it was the last one shown', async ({ page }) => {
    const [listed = []] = LONG_LISTS
    const api = await mockApi(page, { lists: [listed] })
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
      api.lists = [[restored, ...listed.map((entry) => ({ ...entry, current: false }))]]
      return route.fulfill({ json: { commit: V4 } })
    })
    await page.goto(`/pages/${SLUG}`)
    await expect(rows(page)).toHaveCount(5)
    await restoreButton(page, 4).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(confirm(page)).toBeHidden()
    await expect(rows(page)).toHaveCount(6)
    await expect(rows(page).nth(5)).toContainText('Bản cũ 1')
    await expect(restoreButton(page, 5)).toBeFocused()
  })

  test('leaves a page that was taken down as it is', async ({ page }) => {
    const api = await mockApi(page, {}, { ...ENTRY, visibility: 'gone' })
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
      api.lists = [[restored, ...VERSIONS.map((entry) => ({ ...entry, current: false }))]]
      return route.fulfill({ json: { commit: V4 } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await expect(confirm(page)).toContainText('Trang đang ở trạng thái Đã gỡ và vẫn như vậy sau khi khôi phục')
    await expect(confirm(page)).not.toContainText('Riêng tư')
    await expect(confirm(page)).not.toContainText('vẫn mở được')
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(rows(page)).toHaveCount(4)
    await expect(history(page).getByRole('status')).toHaveText(
      'Đã tạo phiên bản mới từ bản 05/12/2026 08:05. Trang vẫn ở trạng thái Đã gỡ.',
    )
  })

  test('says that the version of an app brings its own data sync setting', async ({ page }) => {
    await mockApi(page, {}, { ...ENTRY, type: 'app' })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await expect(confirm(page)).toContainText('Đồng bộ dữ liệu cũng bật hoặc tắt theo bản này')
    await expect(confirm(page)).toContainText('danh sách dữ liệu chỉ nằm trên thiết bị không mất tên nào')
  })

  test('asks what it means when the old version names another customer', async ({ page }) => {
    const api = await mockApi(page)
    const bodies: { customerChange?: string }[] = []
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const body = route.request().postDataJSON() as { customerChange?: string }
      bodies.push(body)
      if (!body.customerChange) {
        const refusal = { code: 'customer_change_required', message: 'x', customer }
        return route.fulfill({ status: 409, json: { error: refusal } })
      }
      const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
      api.lists = [[restored, ...VERSIONS.map((entry) => ({ ...entry, current: false }))]]
      // The hub moved main but could not reset the access yet.
      return route.fulfill({ json: { commit: V4, accessReset: 'pending' } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await expect(confirm(page)).toContainText(
      'Nếu bản này ghi một khách hàng khác, bạn sẽ được hỏi trước khi khôi phục.',
    )
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    const question = confirm(page).getByRole('radiogroup', {
      name: 'Khách hàng đổi từ “Khách hàng C” sang “Khách hàng B”. Thay đổi này là:',
    })
    await expect(question).toBeFocused()
    await expect(question.getByRole('radio', { checked: true })).toHaveCount(0)
    // The question takes the place of the refusal and of the sentence that announced it.
    await expect(confirm(page).getByRole('alert')).toBeEmpty()
    await expect(confirm(page)).not.toContainText('bạn sẽ được hỏi')
    await expect(question.getByRole('radio', { name: 'Giao cho khách khác' })).toHaveAccessibleDescription(
      /dữ liệu ứng dụng đã lưu bị xoá khỏi hub và không hoàn tác được\.$/,
    )

    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(question).toHaveAttribute('aria-invalid', 'true')
    await expect(question).toContainText('Chọn một trong hai để tiếp tục.')
    await expect(question).toBeFocused()
    expect(bodies).toHaveLength(1)
    await question.getByRole('radio', { name: 'Giao cho khách khác' }).check()
    await expect(question).not.toHaveAttribute('aria-invalid', 'true')
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(confirm(page)).toBeHidden()
    expect(bodies).toEqual([{ commit: V2 }, { commit: V2, customerChange: 'transfer', customer }])
    await expect(history(page).getByRole('status')).toContainText(
      'Hub chưa đặt lại được quyền truy cập: mật khẩu và link chia sẻ của khách cũ có thể vẫn mở được trang. Mở mục Quyền truy cập và đặt trang về Riêng tư ngay.',
    )

    // The next restore starts without a question.
    await restoreButton(page, 2).click()
    await expect(confirm(page)).toContainText('bạn sẽ được hỏi')
    await expect(confirm(page).getByRole('radiogroup')).toHaveCount(0)
  })

  test('asks before the copies of the data are deleted, also after the question about the customer', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const bodies: Record<string, unknown>[] = []
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    const exclusions = ['localStorage:pin', 'indexedDB:nhat-ky']
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>
      bodies.push(body)
      const refuse = (error: object) => route.fulfill({ status: 409, json: { error: { message: 'x', ...error } } })
      if (!body.customerChange) return refuse({ code: 'customer_change_required', customer })
      if (!body.deleteCopiesFor) return refuse({ code: 'copies_deletion_required', exclusions })
      const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
      api.lists = [[restored, ...VERSIONS.map((entry) => ({ ...entry, current: false }))]]
      return route.fulfill({ json: { commit: V4 } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    const go = confirm(page).getByRole('button', { name: 'Khôi phục' })
    await go.click()
    await confirm(page).getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
    await go.click()
    const consent = confirm(page).getByRole('checkbox', { name: 'Xoá mọi bản dữ liệu của trang mà hub đang giữ' })
    await expect(consent).toBeFocused()
    await expect(consent).not.toBeChecked()
    await expect(consent).toHaveAccessibleDescription(/pin \(khoá localStorage\).*nhat-ky \(cơ sở dữ liệu IndexedDB\)/)
    await expect(consent).toHaveAccessibleDescription(/^Chưa ghi gì\. .*repo docs-hub-backup không bị xoá/)
    await expect(confirm(page).getByRole('alert')).toBeEmpty()
    const width = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth] as const)
    expect(width[0]).toBeLessThanOrEqual(width[1])

    await go.click()
    await expect(consent).toHaveAttribute('aria-invalid', 'true')
    // Read out by itself: the focus goes to the checkbox before its description has the error.
    await expect(confirm(page).locator('[aria-live="polite"]')).toHaveText('Đánh dấu ô này thì mới tiếp tục được.')
    await expect(consent).toBeFocused()
    expect(bodies).toHaveLength(2)
    await consent.check()
    await go.click()
    await expect(confirm(page)).toBeHidden()
    expect(bodies).toEqual([
      { commit: V2 },
      { commit: V2, customerChange: 'rename', customer },
      { commit: V2, customerChange: 'rename', customer, deleteCopiesFor: exclusions },
    ])

    // The next restore starts without a question.
    await restoreButton(page, 2).click()
    await expect(confirm(page).getByRole('checkbox')).toHaveCount(0)
  })

  test('does not ask about the copies of a page that goes to another customer', async ({ page }) => {
    await mockApi(page)
    const bodies: Record<string, unknown>[] = []
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>
      bodies.push(body)
      const refuse = (error: object) => route.fulfill({ status: 409, json: { error: { message: 'x', ...error } } })
      if (!body.customerChange) return refuse({ code: 'customer_change_required', customer })
      if (body.customerChange === 'rename') {
        return refuse({ code: 'copies_deletion_required', exclusions: ['localStorage:pin'] })
      }
      return refuse({ code: 'head_moved' })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    const go = confirm(page).getByRole('button', { name: 'Khôi phục' })
    await go.click()
    await confirm(page).getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
    await go.click()
    await expect(confirm(page).getByRole('checkbox')).toBeVisible()
    // A transfer deletes them anyway, and its own answer says so.
    await confirm(page).getByRole('radio', { name: 'Giao cho khách khác' }).check()
    await expect(confirm(page).getByRole('checkbox')).toHaveCount(0)
    await go.click()
    await expect(confirm(page).getByRole('alert')).toContainText('Repo nội dung vừa có thay đổi khác')
    expect(bodies.at(-1)).toEqual({ commit: V2, customerChange: 'transfer', customer })
  })

  test('asks again with nothing chosen after the dialog was cancelled', async ({ page }) => {
    await mockApi(page)
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    await page.route(`**/api/pages/${SLUG}/restore`, (route) =>
      route.fulfill({ status: 409, json: { error: { code: 'customer_change_required', message: 'x', customer } } }),
    )
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await confirm(page).getByRole('radio', { name: 'Giao cho khách khác' }).check()
    await confirm(page).getByRole('button', { name: 'Huỷ' }).click()
    await expect(confirm(page)).toBeHidden()

    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(confirm(page).getByRole('radiogroup')).toBeVisible()
    await expect(confirm(page).getByRole('radio', { checked: true })).toHaveCount(0)
  })

  test('says which answer a restore with a lost answer used when another one is chosen now', async ({ page }) => {
    await mockApi(page)
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    const bodies: { customerChange?: string }[] = []
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const body = route.request().postDataJSON() as { customerChange?: string }
      bodies.push(body)
      if (bodies.length === 1) {
        return route.fulfill({
          status: 409,
          json: { error: { code: 'customer_change_required', message: 'x', customer } },
        })
      }
      if (bodies.length === 2) return route.abort('connectionreset')
      return route.fulfill({ status: 409, json: { error: { code: 'already_current', message: 'x' } } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await confirm(page).getByRole('radio', { name: 'Giao cho khách khác' }).check()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(confirm(page).getByRole('alert')).toContainText('chưa rõ kết quả')
    await confirm(page).getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(confirm(page).getByRole('alert')).toHaveText(
      'Trang đang có đúng nội dung của phiên bản này, không cần khôi phục. Nếu lần đó đã xong, hub đã dùng lựa chọn “Giao cho khách khác” của lần gửi trước, không phải lựa chọn đang chọn. Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.',
    )
    expect(bodies.map((body) => body.customerChange)).toEqual([undefined, 'transfer', 'rename'])
  })

  test('says what became of the access when a transfer was not a new version', async ({ page }) => {
    await mockApi(page)
    const names = [
      { from: 'Khách hàng C', to: 'Khách hàng B' },
      { from: 'Khách hàng D', to: 'Khách hàng B' },
    ]
    const answers = [
      { code: 'customer_change_required', message: 'x', customer: names[0] },
      // Other names by now, after the hub had given the page away.
      { code: 'customer_change_required', message: 'x', customer: names[1], accessReset: 'done' },
      { code: 'already_current', message: 'x' },
    ]
    await page.route(`**/api/pages/${SLUG}/restore`, (route) =>
      route.fulfill({ status: 409, json: { error: answers.shift() } }),
    )
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    const send = confirm(page).getByRole('button', { name: 'Khôi phục' })
    const transfer = confirm(page).getByRole('radio', { name: 'Giao cho khách khác' })
    const alert = confirm(page).getByRole('alert')
    await send.click()
    await transfer.check()
    await expect(alert).toBeEmpty()
    await send.click()
    await expect(alert).toContainText('Dù vậy, hub đã làm theo lựa chọn “Giao cho khách khác”')
    await expect(transfer).not.toBeChecked()
    await transfer.check()
    await send.click()
    await expect(alert).toContainText('Lựa chọn “Giao cho khách khác” chưa được thực hiện. Mở mục Quyền truy cập')
  })

  test('remembers a transfer with a lost answer after the dialog was cancelled', async ({ page }) => {
    await mockApi(page)
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    const asks = error409('customer_change_required', { customer })
    const answers = [asks, null, asks, error409('already_current')]
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const answer = answers.shift()
      return answer ? route.fulfill(answer) : route.abort('connectionreset')
    })
    await page.goto(`/pages/${SLUG}`)
    const send = confirm(page).getByRole('button', { name: 'Khôi phục' })
    const alert = confirm(page).getByRole('alert')
    const giveAway = async () => {
      await restoreButton(page, 1).click()
      await send.click()
      await confirm(page).getByRole('radio', { name: 'Giao cho khách khác' }).check()
      await send.click()
    }
    await giveAway()
    await expect(alert).toContainText('chưa rõ kết quả')
    await confirm(page).getByRole('button', { name: 'Huỷ' }).click()
    await expect(confirm(page)).toBeHidden()
    // The first attempt may have given the page away: nothing says that it did not.
    await giveAway()
    await expect(alert).toHaveText(
      'Trang đang có đúng nội dung của phiên bản này, không cần khôi phục. Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.',
    )
  })

  test('sends nothing without a network and says so', async ({ page, context }) => {
    await mockApi(page)
    let called = false
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      called = true
      return route.fulfill({ json: { commit: V4 } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await context.setOffline(true)
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await expect(confirm(page).getByRole('alert')).toHaveText(
      'Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.',
    )
    expect(called).toBe(false)
    await context.setOffline(false)
  })

  test('closes while the restore runs, which goes on and says how it ended', async ({ page }) => {
    await mockApi(page)
    let answer: (() => Promise<void>) | undefined
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      answer = () => route.fulfill({ status: 409, json: { error: { code: 'head_moved', message: 'x' } } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    const close = confirm(page).getByRole('button', { name: 'Đóng' })
    await expect(close).toBeEnabled()
    await expect(confirm(page).getByRole('status')).toHaveText(
      'Đóng hộp thoại không dừng việc đang làm; kết quả sẽ hiện trên màn hình.',
    )
    await close.click()
    await expect(confirm(page)).toBeHidden()
    // One restore at a time, and the row says which one runs.
    await expect(
      rows(page)
        .nth(1)
        .getByRole('button', { name: /^Đang khôi phục: / }),
    ).toBeDisabled()
    await expect(restoreButton(page, 2)).toBeDisabled()

    await expect.poll(() => answer !== undefined).toBe(true)
    await answer?.()
    const failed = history(page).getByRole('alert').filter({ hasText: 'chưa khôi phục' })
    await expect(failed).toHaveText(
      'Về bản 05/12/2026 08:05: Repo nội dung vừa có thay đổi khác nên chưa khôi phục. Xem lại danh sách phiên bản rồi thử lại.',
    )
    await expect(page.locator(':focus')).toContainText('chưa khôi phục')
    await expect(restoreButton(page, 2)).toBeEnabled()
  })

  test('says that it needs an answer when the hub asks after the dialog was closed', async ({ page }) => {
    await mockApi(page)
    const customer = { from: 'Khách hàng C', to: 'Khách hàng B' }
    let answer: (() => Promise<void>) | undefined
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      const refusal = { code: 'customer_change_required', message: 'x', customer }
      answer = () => route.fulfill({ status: 409, json: { error: refusal } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await confirm(page).getByRole('button', { name: 'Đóng' }).click()
    await expect(confirm(page)).toBeHidden()
    await expect.poll(() => answer !== undefined).toBe(true)
    await answer?.()
    await expect(history(page).getByRole('alert').filter({ hasText: 'Chưa khôi phục' })).toHaveText(
      'Về bản 05/12/2026 08:05: Chưa khôi phục: bản này ghi một khách hàng khác. Bấm Khôi phục ở bản đó để chọn sửa tên hay giao cho khách khác.',
    )
    // The question waits in the dialog.
    await restoreButton(page, 1).click()
    await expect(confirm(page).getByRole('radiogroup')).toBeVisible()
    await expect(confirm(page).getByRole('alert')).toBeEmpty()
  })

  test('says how a restore ended when the screen was left and opened again meanwhile', async ({ page }) => {
    const api = await mockApi(page)
    const answers: ((response: object) => Promise<void>)[] = []
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      answers.push((response) => route.fulfill(response))
    })
    /** Starts a restore and leaves for the catalog without loading the hub again. */
    const leave = async (count: number) => {
      await restoreButton(page, 1).click()
      await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
      await confirm(page).getByRole('button', { name: 'Đóng' }).click()
      await expect.poll(() => answers.length).toBe(count)
      await toCatalog()
    }
    const toCatalog = async () => {
      await page.getByRole('link', { name: 'Danh mục' }).first().click()
      // The page screen is gone only once the catalog shows.
      await expect(page.getByRole('searchbox')).toBeVisible()
    }
    const comeBackWhileItRuns = async () => {
      await page.goBack()
      await expect(history(page).getByRole('status')).toHaveText('Đang khôi phục một phiên bản. Kết quả sẽ hiện ở đây.')
      await expect(
        rows(page)
          .nth(1)
          .getByRole('button', { name: /^Đang khôi phục: / }),
      ).toBeDisabled()
      await expect(restoreButton(page, 2)).toBeDisabled()
    }
    const failed = history(page).getByRole('alert').filter({ hasText: 'chưa khôi phục' })
    await page.goto(`/pages/${SLUG}`)
    await leave(1)
    await comeBackWhileItRuns()
    await answers[0]?.({ status: 409, json: { error: { code: 'head_moved', message: 'x' } } })
    await expect(failed).toContainText('Về bản 05/12/2026 08:05: ')
    await expect(history(page).getByRole('status')).toBeEmpty()
    await expect(restoreButton(page, 2)).toBeEnabled()

    // It is told once, and a dialog that is only looked at does not take it away.
    await restoreButton(page, 2).click()
    await confirm(page).getByRole('button', { name: 'Huỷ' }).click()
    await expect(failed).toBeVisible()
    await toCatalog()
    await page.goBack()
    await expect(rows(page)).toHaveCount(3)
    await expect(failed).toHaveCount(0)

    await leave(2)
    await comeBackWhileItRuns()
    const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
    api.lists = [[restored, ...VERSIONS.map((entry) => ({ ...entry, current: false }))]]
    await answers[1]?.({ json: { commit: V4, accessReset: 'pending' } })
    await expect(history(page).getByRole('status')).toContainText(
      'Đã khôi phục: trang đang chạy nội dung của bản 05/12/2026 08:05.',
    )
    await expect(history(page).getByRole('status')).toContainText('Hub chưa đặt lại được quyền truy cập')
  })

  test('says how a restore ended before the screen was opened again', async ({ page }) => {
    const api = await mockApi(page)
    let answer: ((response: object) => Promise<void>) | undefined
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      answer = (response) => route.fulfill(response)
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await confirm(page).getByRole('button', { name: 'Đóng' }).click()
    await expect.poll(() => answer !== undefined).toBe(true)
    await page.getByRole('link', { name: 'Danh mục' }).first().click()
    await expect(page.getByRole('searchbox')).toBeVisible()
    const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
    api.lists = [[restored, ...VERSIONS.map((entry) => ({ ...entry, current: false }))]]
    const before = api.listRequests
    await answer?.({ json: { commit: V4, accessReset: 'pending' } })
    await page.goBack()
    await expect.poll(() => api.listRequests).toBeGreaterThan(before)
    const status = history(page).getByRole('status')
    await expect(status).toContainText('Đã khôi phục: trang đang chạy nội dung của bản 05/12/2026 08:05.')
    await expect(status).toContainText('Hub chưa đặt lại được quyền truy cập')
    // The warning is still needed after a look at another version.
    await restoreButton(page, 2).click()
    await confirm(page).getByRole('button', { name: 'Huỷ' }).click()
    await expect(confirm(page)).toBeHidden()
    await expect(status).toContainText('Hub chưa đặt lại được quyền truy cập')
  })

  test('keeps the news of a restore for the next visit when the list cannot be loaded', async ({ page }) => {
    const api = await mockApi(page)
    let answer: ((response: object) => Promise<void>) | undefined
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      answer = (response) => route.fulfill(response)
    })
    const toCatalog = async () => {
      await page.getByRole('link', { name: 'Danh mục' }).first().click()
      await expect(page.getByRole('searchbox')).toBeVisible()
    }
    await page.clock.install()
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 1).click()
    await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
    await confirm(page).getByRole('button', { name: 'Đóng' }).click()
    await expect.poll(() => answer !== undefined).toBe(true)
    await toCatalog()
    await answer?.({ json: { commit: V4, accessReset: 'pending' } })
    // The list that was loaded is forgotten by now, and GitHub does not answer.
    await page.clock.fastForward('10:00')
    const broken = /\/api\/pages\/[^/]+\/versions(\?.*)?$/
    await page.route(broken, (route) => route.fulfill(error(404, 'not_found')))
    await page.goBack()
    await expect(history(page).getByRole('alert').filter({ hasText: 'Không tìm thấy' })).toBeVisible()
    await toCatalog()
    await page.unroute(broken)
    const restored = version(V4, 'restore', new Date().toISOString(), { source: 'hub', current: true })
    api.lists = [[restored, ...VERSIONS.map((entry) => ({ ...entry, current: false }))]]
    await page.clock.fastForward('10:00')
    await page.goBack()
    await expect(history(page).getByRole('status')).toContainText('Hub chưa đặt lại được quyền truy cập')
  })

  test('does nothing when cancelled, and gives the focus back', async ({ page }) => {
    await mockApi(page)
    let called = false
    await page.route(`**/api/pages/${SLUG}/restore`, (route) => {
      called = true
      return route.fulfill({ json: { commit: V4 } })
    })
    await page.goto(`/pages/${SLUG}`)
    await restoreButton(page, 2).click()
    for (const name of ['Huỷ', 'Khôi phục']) {
      const box = await confirm(page).getByRole('button', { name }).boundingBox()
      expect(box?.height).toBeGreaterThanOrEqual(44)
    }
    await confirm(page).getByRole('button', { name: 'Huỷ' }).click()
    await expect(confirm(page)).toBeHidden()
    await expect(restoreButton(page, 2)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(confirm(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(confirm(page)).toBeHidden()
    expect(called).toBe(false)
  })

  for (const [name, answer, text] of [
    ['a missing version', error(404, 'version_not_found'), 'Không tìm thấy phiên bản này'],
    ['the same content', error(409, 'already_current'), 'không cần khôi phục'],
    ['a moved branch', error(409, 'head_moved'), 'vừa có thay đổi khác'],
    ['a rule of the repo', error(409, 'commit_refused'), 'GitHub không cho ghi vào nhánh main'],
    ['a rate limit', error(429, 'github_busy'), 'giới hạn số lần gọi'],
    // The hub may have moved `main` before GitHub failed.
    ['a GitHub error', error(502, 'github_error'), 'chưa rõ kết quả. Xem lại danh sách phiên bản trước khi thử lại'],
    ['no GitHub App', error(503, 'github_not_configured'), 'thiếu cấu hình'],
  ] as const) {
    test(`explains ${name}`, async ({ page }) => {
      const api = await mockApi(page)
      await page.route(`**/api/pages/${SLUG}/restore`, (route) => route.fulfill(answer))
      await page.goto(`/pages/${SLUG}`)
      await restoreButton(page, 1).click()
      const before = api.listRequests
      await confirm(page).getByRole('button', { name: 'Khôi phục' }).click()
      await expect(confirm(page).getByRole('alert')).toContainText(text)
      await expect(confirm(page).getByRole('button', { name: 'Khôi phục' })).toBeEnabled()
      await expect.poll(() => api.listRequests).toBeGreaterThan(before)
    })
  }
})

test.describe('large files', () => {
  /** Base64 of invented bytes that do not repeat. */
  function picture(seed: number, length: number): string {
    const bytes = Buffer.alloc(length)
    let state = seed
    for (let i = 0; i < length; i++) {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
      bytes[i] = state >>> 16
    }
    return bytes.toString('base64')
  }

  /** A page of about 3.5 MB: 5,000 steps of text with 13 pictures between them. */
  function largePage({ edited }: { edited: boolean }): string {
    const lines: string[] = ['<!doctype html>', '<html lang="vi"><body>']
    for (let i = 0; i < 5_000; i++) {
      if (edited && i % 250 === 100) lines.push(`<p class="moi">Bước thêm ${i}: kiểm tra lại dịch vụ.</p>`)
      const port = edited && i % 200 === 50 ? 9000 + i : 8000 + i
      lines.push(`<p>Bước ${i}: mở cổng <b>${port}</b> rồi khởi động lại dịch vụ và ghi kết quả vào sổ.</p>`)
      if (i % 400 === 0) {
        const seed = edited && i === 2_000 ? 999 : i + 1
        lines.push(`<img alt="Hình ${i}" src="data:image/png;base64,${picture(seed, 180_000)}">`)
      }
    }
    lines.push('</body></html>')
    return lines.join('\n')
  }

  // PLAN T4.4: under 3 s on the iPhone viewport. The second run slows the page down 4 times; Chromium does not slow Web
  // Workers down with it, so it also prints how long the worker took.
  for (const { rate, limit } of [
    { rate: 1, limit: 3_000 },
    { rate: 4, limit: 10_000 },
  ]) {
    test(`compares 3.5 MB of HTML within ${limit / 1000} s, page CPU ${rate}x slower`, async ({ page }, testInfo) => {
      const before = largePage({ edited: false })
      const after = largePage({ edited: true })
      expect(Buffer.byteLength(after)).toBeGreaterThan(3.5 * 1024 * 1024)
      const api = await mockApi(page, {
        files: { [V1]: { 'site/index.html': '<p>a</p>' }, [V2]: { 'site/index.html': '<p>b</p>' } },
      })
      await page.addInitScript(() => {
        const times: number[] = []
        Object.assign(window, { __workerTimes: times })
        window.Worker = class extends Worker {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options)
            times.push(performance.now())
            this.addEventListener('message', () => times.push(performance.now()))
          }
        }
      })
      // Warm up the Vite dev server first: its on-demand compile is not part of the hub's own time.
      await page.goto(compareUrl(V1, V2))
      const diff = diffOf(page, 'index.html')
      await expect(diff).toBeVisible({ timeout: 20_000 })
      api.files = { [V2]: { 'site/index.html': before }, [V3]: { 'site/index.html': after } }
      await page.goto(`/pages/${SLUG}`)
      await expect(rows(page)).toHaveCount(3)

      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate })
      const started = Date.now()
      await compareLink(page, 0).click()
      await expect(diff).toBeVisible({ timeout: 30_000 })
      const elapsed = Date.now() - started
      const [from = 0, to = 0] = await page.evaluate(
        () => (window as unknown as { __workerTimes: number[] }).__workerTimes,
      )
      const result = `3.5 MB, CPU ${rate}x: ${elapsed} ms in all, ${Math.round(to - from)} ms of it in the worker`
      testInfo.annotations.push({ type: 'comparison', description: result })
      console.log(`[${testInfo.project.name}] ${result}`)
      expect(elapsed).toBeLessThan(limit)

      await expect(page.getByText('Thêm 46 dòng, bớt 26 dòng.')).toBeVisible()
      await expect(diff.getByRole('row').filter({ hasText: 'data:image/png' })).not.toHaveCount(0)
      expect(await diff.getByRole('row').count()).toBeLessThan(600)
      await expectNoSideScroll(page)
    })
  }
})
