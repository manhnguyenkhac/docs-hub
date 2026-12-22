import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Locator, type Page, type Route, test } from '@playwright/test'
import { strToU8, zipSync } from 'fflate'

// Publish screen (T4.1). The hub API is mocked with page.route (invented data); the Worker endpoints have their own
// tests. Every blob and commit the screen sends is recorded, so the tests can check the exact bytes.

const COMMIT = 'c'.repeat(40)
const BASE = { commit: 'a'.repeat(40), tree: 'b'.repeat(40) }

const ENTRY = {
  slug: 'cai-dat',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: 'Khách hàng B',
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
const META = {
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: 'Khách hàng B',
  status: 'active',
  tags: ['máy chủ'],
  entry: 'index.html',
  spa: false,
  sync: false,
}

const gitSha = (content: string | Uint8Array) => {
  const bytes = Buffer.from(content)
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}
const apiError = (route: Route, status: number, code: string, headers: Record<string, string> = {}) =>
  route.fulfill({ status, headers, json: { error: { code, message: code } } })

interface Sent {
  /** Content of every stored blob, in the order it arrived. */
  blobs: string[]
  commits: Record<string, unknown>[]
}

/** Answers the hub API; `onBlob` and `onCommit` may answer a request themselves and return true. */
async function mockApi(
  page: Page,
  options: {
    onBlob?: (route: Route, count: number) => Promise<boolean>
    onCommit?: (route: Route, count: number) => Promise<boolean>
    /** What the hub answers about the access of a page that goes to another customer. */
    accessReset?: 'done' | 'pending'
  } = {},
): Promise<Sent> {
  const sent: Sent = { blobs: [], commits: [] }
  let blobRequests = 0
  await page.route('**/api/**', (route) => apiError(route, 404, 'not_found'))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [ENTRY] } }))
  await page.route('**/api/publish/blobs', async (route) => {
    blobRequests += 1
    if (await options.onBlob?.(route, blobRequests)) return
    const { content, encoding } = route.request().postDataJSON() as { content: string; encoding: string }
    expect(encoding).toBe('base64')
    const bytes = Buffer.from(content, 'base64')
    sent.blobs.push(bytes.toString('utf8'))
    await route.fulfill({ json: { sha: gitSha(bytes) } })
  })
  await page.route('**/api/publish/commit', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    sent.commits.push(body)
    if (await options.onCommit?.(route, sent.commits.length)) return
    const transfer = body.customerChange === 'transfer'
    await route.fulfill({ json: { commit: COMMIT, ...(transfer && { accessReset: options.accessReset ?? 'done' }) } })
  })
  await mockDeploy(page)
  return sent
}

/** The list of versions after the commit, with its deploy; a test changes `status` while the screen is open. */
async function mockDeploy(page: Page): Promise<{ status: string | null; requests: number }> {
  const deploy = { status: 'pending' as string | null, requests: 0 }
  await page.route('**/api/pages/*/versions?*', (route) => {
    deploy.requests += 1
    const made = {
      commit: COMMIT,
      message: 'publish(trang): Bản mới',
      createdAt: new Date().toISOString(),
      source: 'hub',
      deployStatus: deploy.status,
      current: true,
    }
    return route.fulfill({ json: { versions: [made], nextPage: null } })
  })
  return deploy
}

/** The existing page `cai-dat` with these files in its current version; `onList` may answer the listing itself. */
async function mockExisting(
  page: Page,
  current: Record<string, string>,
  { base = BASE, truncated = false, onList }: MockExisting = {},
): Promise<void> {
  await page.route('**/api/pages/cai-dat/meta', (route) => route.fulfill({ json: { meta: META, ...base } }))
  await page.route(`**/api/pages/cai-dat/versions/${base.commit}/files`, async (route) => {
    if (await onList?.(route)) return
    await route.fulfill({
      json: {
        sha: base.tree,
        truncated,
        tree: [
          { path: 'page.json', type: 'blob', sha: gitSha('{}'), size: 2 },
          { path: 'site', type: 'tree', sha: 'e'.repeat(40) },
          ...Object.entries(current).map(([name, content]) => ({
            path: `site/${name}`,
            type: 'blob',
            sha: gitSha(content),
            size: Buffer.byteLength(content),
          })),
        ],
      },
    })
  })
}
interface MockExisting {
  base?: { commit: string; tree: string }
  truncated?: boolean
  onList?: (route: Route) => Promise<boolean>
}

const file = (name: string, content: string | Uint8Array) => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(content),
})
const listed = (filePath: string, content: string | Uint8Array) => ({
  path: filePath,
  sha: gitSha(content),
  size: Buffer.from(content).length,
})
const picker = (page: Page) => page.getByLabel('Chọn file hoặc .zip')
const publishButton = (page: Page) => page.getByRole('button', { name: 'Đăng trang', exact: true })
const newVersionButton = (page: Page) => page.getByRole('button', { name: 'Đăng phiên bản mới' })
/** The same button when files of the current version are not among the chosen ones. */
const droppingButton = (page: Page, count: number) =>
  page.getByRole('button', { name: `Đăng và bỏ ${count} file`, exact: true })
const published = (page: Page) => page.getByRole('heading', { name: 'Đã đăng trang' })

async function fillRequired(page: Page): Promise<void> {
  await page.getByLabel('Loại trang').selectOption({ label: 'Hướng dẫn' })
  await page.getByLabel('Dự án', { exact: true }).fill('Dự án A')
}

async function paste(page: Page, html: string): Promise<void> {
  await page.getByText('Dán HTML').click()
  await page.getByLabel('Mã HTML').fill(html)
}

const HTML = '<!doctype html>\n<title>Hướng dẫn đổi mật khẩu</title>\n<h1>Đổi mật khẩu</h1>\n'

test('publishes a pasted page with only the required fields', async ({ page }) => {
  const sent = await mockApi(page)
  let pages: unknown[] = [ENTRY]
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages } }))
  await page.goto('/')
  await page.getByRole('link', { name: 'Đăng trang' }).click()
  await paste(page, HTML)
  await expect(page.getByText(/^1 file · /)).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Hướng dẫn đổi mật khẩu')
  await expect(page.getByLabel('Địa chỉ')).toHaveValue('huong-dan-doi-mat-khau')
  await fillRequired(page)
  await publishButton(page).click()

  const result = page.getByRole('region', { name: 'Đã đăng trang' })
  await expect(result).toContainText('Hướng dẫn đổi mật khẩu')
  await expect(result).toContainText('thường mất vài phút')
  await expect(result.getByRole('heading')).toBeFocused()
  expect(sent.blobs).toEqual([HTML])
  expect(sent.commits).toEqual([
    {
      slug: 'huong-dan-doi-mat-khau',
      meta: {
        title: 'Hướng dẫn đổi mật khẩu',
        type: 'guide',
        project: 'Dự án A',
        status: 'active',
        tags: [],
        entry: 'index.html',
        spa: false,
        sync: false,
      },
      files: [listed('index.html', HTML)],
      baseTree: null,
    },
  ])

  // The hub could not write its catalog with the commit: the page follows later, and the link opens its screen.
  const waiting = result.getByText('Đang chờ trang hiện trong danh mục…')
  await expect(waiting).toBeVisible()
  pages = [ENTRY, { ...ENTRY, slug: 'huong-dan-doi-mat-khau', title: 'Hướng dẫn đổi mật khẩu' }]
  await expect(waiting).toBeHidden({ timeout: 10_000 })
  await result.getByRole('link', { name: 'Xem thông tin trang' }).click()
  await expect(page).toHaveURL(/\/pages\/huong-dan-doi-mat-khau$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Hướng dẫn đổi mật khẩu' })).toBeVisible()
})

const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)

/** Publishes a pasted page on a page with a mocked clock and returns the result on the screen. */
async function publishPasted(page: Page): Promise<Locator> {
  await page.goto('/publish')
  await paste(page, HTML)
  await page.clock.runFor(1_000)
  await fillRequired(page)
  await publishButton(page).click()
  return page.getByRole('region', { name: 'Đã đăng trang' })
}

test('follows the new version until it runs, then offers to open the page', async ({ page }) => {
  await page.clock.install()
  await mockApi(page)
  const deploy = await mockDeploy(page)
  const result = await publishPasted(page)
  const progress = result.getByRole('status').filter({ hasText: 'mạng' })
  const open = result.getByRole('link', { name: 'Mở trang' })
  await expect(progress).toHaveText('Đang đưa lên mạng, thường mất vài phút.')
  await expect(open).toHaveCount(0)

  await setVisibility(page, 'hidden')
  const whenHidden = deploy.requests
  await page.clock.runFor(60_000)
  expect(deploy.requests).toBe(whenHidden)
  await setVisibility(page, 'visible')

  deploy.status = 'live'
  await page.clock.runFor(11_000)
  await expect(result.getByRole('status').filter({ hasText: 'Trang đang chạy phiên bản này.' })).toBeVisible()
  await expect(open).toHaveAttribute('href', '/go/huong-dan-doi-mat-khau')
  expect(await height(open)).toBeGreaterThanOrEqual(44)
  // What the owner was reading keeps the focus.
  await expect(result.getByRole('heading')).toBeFocused()
  const settled = deploy.requests
  await page.clock.runFor(60_000)
  expect(deploy.requests).toBe(settled)
})

test('says when the new version does not get online, and stops asking after ten minutes', async ({ page }) => {
  await page.clock.install()
  await mockApi(page)
  const deploy = await mockDeploy(page)
  const result = await publishPasted(page)
  await expect(result).toContainText('Đang đưa lên mạng')
  await page.clock.fastForward('10:01')
  await expect(result).toContainText('ngừng theo dõi. Xem lại sau ở mục Phiên bản của trang.')
  await page.waitForTimeout(500)
  const stopped = deploy.requests
  await page.clock.runFor(60_000)
  expect(deploy.requests).toBe(stopped)

  deploy.status = 'failed'
  await result.getByRole('button', { name: 'Đăng trang khác' }).click()
  const second = await publishPasted(page)
  await expect(second).toContainText('Đưa lên mạng bị lỗi nên phiên bản này chưa chạy. Nội dung đã lưu, không mất.')
  await expect(second.getByRole('link', { name: 'Mở trang' })).toHaveCount(0)
})

test('follows no deploy for a page that was taken down', async ({ page }) => {
  await mockApi(page)
  const deploy = await mockDeploy(page)
  deploy.status = 'live'
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [{ ...ENTRY, visibility: 'gone' }] } }))
  await mockExisting(page, { 'index.html': 'cũ' })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await newVersionButton(page).click()
  const result = page.getByRole('region', { name: 'Đã đăng phiên bản mới' })
  await expect(result).toContainText('Trang vẫn ở trạng thái Đã gỡ.')
  await expect(result.getByRole('link', { name: 'Mở trang' })).toHaveCount(0)
})

test('leaves out a file that cannot be published without choosing the others again', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  const good = { 'index.html': '<title>Trang nhiều file</title>', 'kieu.css': 'h1{}', 'js/app.js': 'let a = 1' }
  const archive = zipSync({
    ...Object.fromEntries(Object.entries(good).map(([name, content]) => [name, strToU8(content)])),
    'x/.npmrc': strToU8('x'),
    'functions/a.js': strToU8('x'),
  })
  await picker(page).setInputFiles([file('trang.zip', archive)])
  const chosen = page.getByRole('list', { name: 'Các file đã chọn' }).getByRole('listitem')
  const problems = page.getByRole('alert').filter({ hasText: 'Chưa đăng được các file này' })
  // The files that are in the way come first.
  await expect(chosen).toHaveText([/x\/\.npmrc/, /functions\/a\.js/, /index\.html/, /kieu\.css/, /js\/app\.js/])
  await expect(problems.getByRole('listitem')).toHaveCount(2)

  const drop = (name: string) => page.getByRole('button', { name: `Bỏ ${name}`, exact: true })
  expect(await height(drop('x/.npmrc'))).toBeGreaterThanOrEqual(44)
  await drop('x/.npmrc').click()
  await expect(page.getByText('Đã bỏ "x/.npmrc", còn 4 file.')).toBeVisible()
  await expect(drop('functions/a.js')).toBeFocused()
  await expect(problems.getByRole('listitem')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(problems).toHaveCount(0)
  // No bad file is left: the focus is on what will be published, not on the button of a good file.
  await expect(page.locator(':focus')).toContainText(/^3 file · /)
  await drop('kieu.css').click()
  await expect(drop('js/app.js')).toBeFocused()

  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits[0]?.files).toEqual([
    listed('index.html', good['index.html']),
    listed('js/app.js', good['js/app.js']),
  ])
})

test('goes back to choosing files when the only one is left out', async ({ page }) => {
  await mockApi(page)
  await page.goto('/publish')
  await picker(page).setInputFiles([file('.npmrc', 'x')])
  await page.getByRole('button', { name: 'Bỏ .npmrc' }).click()
  await expect(page.getByText('Đã bỏ ".npmrc". Hãy chọn file khác.')).toBeVisible()
  await expect(picker(page)).toBeFocused()
  await expect(page.getByRole('list', { name: 'Các file đã chọn' })).toHaveCount(0)
})

test('lists the rest of many files on request', async ({ page }) => {
  await mockApi(page)
  await page.goto('/publish')
  const files = Array.from({ length: 12 }, (_, i) => file(`trang-${i}.html`, 'x'))
  await picker(page).setInputFiles([file('index.html', 'x'), ...files])
  const chosen = page.getByRole('list', { name: 'Các file đã chọn' }).getByRole('listitem')
  await expect(chosen).toHaveCount(8)
  await page.getByRole('button', { name: 'Hiện thêm, còn 5 file' }).click()
  await expect(chosen).toHaveCount(13)
  await expect(page.getByRole('button', { name: /^Hiện thêm/ })).toHaveCount(0)
})

test('takes the HTML block out of a pasted chat answer and never runs the page', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  const html =
    '<!doctype html><title>Trang lạ</title><script>window.__ran=1</script><img src=x onerror="window.__ran=1">'
  await paste(page, `Đây là trang bạn cần:\n\n\`\`\`html\n${html}\n\`\`\`\n\nChúc vui!`)
  await expect(page.getByText('Chỉ lấy khối mã HTML')).toBeVisible()
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.blobs).toEqual([html])
  expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBeUndefined()
})

test('pastes from the clipboard with one tap', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL ?? '' })
  await mockApi(page)
  await page.goto('/publish')
  await page.getByText('Dán HTML').click()
  await page.evaluate((text) => navigator.clipboard.writeText(text), '<title>Từ bộ nhớ tạm</title>')
  await page.getByRole('button', { name: 'Dán từ bộ nhớ tạm' }).click()
  await expect(page.getByLabel('Mã HTML')).toHaveValue('<title>Từ bộ nhớ tạm</title>')
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Từ bộ nhớ tạm')
})

test('saves a single HTML file as index.html', async ({ page }) => {
  const html = '<title>Báo cáo &amp; số liệu</title>'
  const sent = await mockApi(page)
  await page.goto('/publish')
  await picker(page).setInputFiles([file('bao-cao (3).html', html)])
  await expect(page.getByText('File "bao-cao (3).html" được lưu thành "index.html"')).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Báo cáo & số liệu')
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits[0]?.files).toEqual([listed('index.html', html)])
})

test('suggests the only HTML file of a set as the first page, or renames it', async ({ page }) => {
  const html = '<title>Báo cáo quý</title><link rel="stylesheet" href="kieu.css">'
  const files = [file('bao-cao.html', html), file('kieu.css', 'h1{}')]
  const sent = await mockApi(page)
  await page.goto('/publish')
  await picker(page).setInputFiles(files)
  await expect(page.getByText('Không có "index.html", nên trang sẽ mở "bao-cao.html" đầu tiên.')).toBeVisible()
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits[0]).toMatchObject({
    slug: 'bao-cao-quy',
    meta: { entry: 'bao-cao.html' },
    files: [listed('bao-cao.html', html), listed('kieu.css', 'h1{}')],
  })

  await page.getByRole('button', { name: 'Đăng trang khác' }).click()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('')
  await picker(page).setInputFiles(files)
  await page.getByRole('button', { name: 'Đổi tên thành index.html' }).click()
  await expect(page.getByText('Mở đầu tiên: index.html')).toBeVisible()
  await page.getByLabel('Địa chỉ').fill('bao-cao-2')
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits[1]).toMatchObject({
    slug: 'bao-cao-2',
    meta: { entry: 'index.html' },
    files: [listed('index.html', html), listed('kieu.css', 'h1{}')],
  })
})

test('asks for the first page when a set has several HTML files', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  await picker(page).setInputFiles([file('a.html', 'A'), file('b.html', 'B')])
  const missing = page.getByText('Không có file mở đầu tiên "index.html"')
  await expect(missing).toBeVisible()
  await page.getByText('Nâng cao: file mở đầu tiên').click()
  await page.getByLabel('File mở đầu tiên').selectOption('b.html')
  await expect(missing).toBeHidden()
  await page.getByLabel('Tiêu đề').fill('Hai trang')
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits[0]).toMatchObject({ meta: { entry: 'b.html' } })
})

test('publishes a zip without its top folder and says what it skipped', async ({ page }) => {
  const html = '<!doctype html><title>Sổ tay vận hành</title>'
  const image = new Uint8Array([137, 80, 78, 71, 0, 255, 1])
  const archive = zipSync({
    'so-tay/index.html': strToU8(html),
    'so-tay/ảnh/sơ đồ.png': image,
    'so-tay/.DS_Store': strToU8('x'),
    '__MACOSX/so-tay/._index.html': strToU8('x'),
  })
  const sent = await mockApi(page)
  await page.goto('/publish')
  await picker(page).setInputFiles([file('so-tay.zip', archive)])
  await expect(page.getByText(/^2 file · /)).toBeVisible()
  await expect(page.getByText('Đã bỏ qua 2 file hệ thống')).toContainText('"so-tay/.DS_Store"')
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Sổ tay vận hành')
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits).toHaveLength(1)
  expect(sent.commits[0]?.files).toEqual([listed('index.html', html), listed('ảnh/sơ đồ.png', image)])
})

test('publishes a picked folder', async ({ page }, testInfo) => {
  const folder = testInfo.outputPath('trang-moi')
  mkdirSync(path.join(folder, 'js'), { recursive: true })
  writeFileSync(path.join(folder, 'index.html'), '<title>Trang từ thư mục</title>')
  writeFileSync(path.join(folder, 'js', 'app.js'), 'let a = 1')
  writeFileSync(path.join(folder, 'Thumbs.db'), 'x')
  const sent = await mockApi(page)
  await page.goto('/publish')
  await page.getByLabel('Chọn thư mục').setInputFiles(folder)
  await expect(page.getByText('Đã bỏ qua 1 file hệ thống')).toBeVisible()
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  const files = sent.commits[0]?.files as { path: string }[]
  expect(files.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
    listed('index.html', '<title>Trang từ thư mục</title>'),
    listed('js/app.js', 'let a = 1'),
  ])
})

test('shows what is wrong, moves the focus there and sends nothing', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  await publishButton(page).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Chưa có file nào.' })).toBeFocused()
  await expect(
    page.getByText('Cần sửa trước khi đăng: File của trang, Địa chỉ, Tiêu đề, Loại trang, Dự án.'),
  ).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveAccessibleDescription('Nhập tiêu đề của trang.')

  const archive = zipSync({
    'x/trang.html': strToU8('A'),
    'x/khac.html': strToU8('B'),
    'x/.npmrc': strToU8('x'),
    'x/functions/a.js': strToU8('x'),
  })
  await picker(page).setInputFiles([file('x.zip', archive)])
  const problems = page.getByRole('alert').filter({ hasText: 'Chưa đăng được các file này' })
  await expect(problems.getByRole('listitem')).toHaveText([
    '".npmrc" trông như file bí mật và sẽ bị công khai cùng trang, hãy bỏ file này.',
    '"functions/a.js" dùng tên dành riêng của hub hoặc Cloudflare Pages, hãy đổi tên hoặc bỏ file này.',
    'Không có file mở đầu tiên "index.html" (phân biệt hoa thường).',
  ])
  await page.getByLabel('Tiêu đề').fill('Trang lỗi')
  await fillRequired(page)
  await publishButton(page).click()
  await expect(problems).toBeFocused()

  // With good files the first bad field gets the focus, also inside a folded part.
  await picker(page).setInputFiles([file('index.html', 'A')])
  await page.getByText('Thông tin thêm').click()
  await page.getByLabel('Thẻ').fill('a')
  await page.getByText('Thông tin thêm').click()
  await expect(page.getByLabel('Thẻ')).toBeHidden()
  await page.getByLabel('Dự án', { exact: true }).fill('')
  await publishButton(page).click()
  await expect(page.getByLabel('Dự án', { exact: true })).toBeFocused()
  expect(sent).toEqual({ blobs: [], commits: [] })
})

test('opens the folded part that holds the first error', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  await paste(page, HTML)
  await fillRequired(page)
  await page.getByText('Thông tin thêm').click()
  await page.getByLabel('Thẻ').fill('x'.repeat(41))
  await page.getByText('Thông tin thêm').click()
  await expect(page.getByLabel('Thẻ')).toBeHidden()
  await publishButton(page).click()
  await expect(page.getByLabel('Thẻ')).toBeFocused()
  await expect(page.getByLabel('Thẻ')).toHaveAccessibleDescription(/^Tối đa 20 thẻ/)
  expect(sent).toEqual({ blobs: [], commits: [] })
})

test('explains a zip that cannot be opened and takes the next file', async ({ page }) => {
  await mockApi(page)
  await page.goto('/publish')
  await picker(page).setInputFiles([file('hong.zip', 'không phải zip')])
  await expect(page.getByText('Không mở được file zip')).toBeVisible()
  await picker(page).setInputFiles([file('lon.zip', zipSync({ 'phim.bin': new Uint8Array(26 * 1024 * 1024) }))])
  await expect(page.getByText('"phim.bin" trong file zip lớn hơn 25 MiB.')).toBeVisible()
  // Damaged on the way: a byte of the only, uncompressed file is not what was packed.
  const damaged = Buffer.from(zipSync({ 'index.html': [strToU8('<h1>Xin chào</h1>'), { level: 0 }] }))
  damaged[damaged.indexOf('X')] = 'Y'.charCodeAt(0)
  await picker(page).setInputFiles([file('hong-mot-byte.zip', damaged)])
  await expect(page.getByText('"index.html" trong file zip bị hỏng')).toBeVisible()
  await picker(page).setInputFiles([file('index.html', 'A')])
  await expect(page.getByText(/^1 file · /)).toBeVisible()
  await expect(page.getByText('trong file zip')).toBeHidden()
})

test('warns about secrets and internal addresses without blocking', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  // Built from parts: no address or key marker appears in the repository.
  const address = [10, 20, 30, 40].join('.')
  const marker = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')
  await paste(page, `<title>Kết nối</title><p>ssh ${address}</p><pre>${marker}</pre>`)
  await expect(page.getByText(`"index.html" có địa chỉ IP nội bộ: ${address}.`)).toBeVisible()
  await expect(page.getByText('"index.html" có khoá riêng (private key).')).toBeVisible()
  // The warning belongs to the pasted page, not to the source that is empty.
  await page.getByText('Chọn file', { exact: true }).click()
  await expect(page.getByText('có địa chỉ IP nội bộ')).toBeHidden()
  await page.getByText('Dán HTML').click()
  await expect(page.getByText('có địa chỉ IP nội bộ')).toBeVisible()
  await fillRequired(page)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits).toHaveLength(1)
})

test('checks the address against the catalog and offers to update that page instead', async ({ page }) => {
  const sent = await mockApi(page)
  await mockExisting(page, { 'index.html': 'cũ' })
  await page.goto('/publish')
  const address = page.getByLabel('Địa chỉ')
  await page.getByLabel('Tiêu đề').fill('Đơn hàng Tết 2027')
  await expect(address).toHaveValue('don-hang-tet-2027')
  // Once edited, the address no longer follows the title.
  await address.fill('Đơn hàng')
  await expect(address).toHaveAccessibleDescription(/^Chỉ dùng chữ thường không dấu/)
  await page.getByLabel('Tiêu đề').fill('Tiêu đề khác')
  await expect(address).toHaveValue('Đơn hàng')
  await address.fill('cai-dat')
  await expect(page.getByText('Địa chỉ này đã là của trang "Cài đặt máy chủ".')).toBeVisible()
  await paste(page, HTML)
  await fillRequired(page)
  await publishButton(page).click()
  await expect(address).toBeFocused()
  expect(sent.blobs).toEqual([])

  await page.getByRole('link', { name: 'đăng phiên bản mới cho trang đó' }).click()
  await expect(page).toHaveURL(/\/publish\?slug=cai-dat$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Đăng phiên bản mới' })).toBeVisible()
})

test('publishes a new version: unchanged files are not sent again, dropped files are named', async ({ page }) => {
  const sent = await mockApi(page)
  await mockExisting(page, { 'index.html': 'cũ', 'kieu.css': 'h1{}', 'cu.png': 'ảnh cũ' })
  await page.goto('/publish?slug=cai-dat')
  await expect(page.getByText('Cài đặt máy chủ · cai-dat')).toBeVisible()
  await picker(page).setInputFiles([file('index.html', '<title>Tên khác</title>'), file('kieu.css', 'h1{}')])
  await expect(page.getByText('1 file của phiên bản đang dùng sẽ không còn: "cu.png"')).toBeVisible()
  await page.getByLabel('Ghi chú cho phiên bản này').fill(' Sửa bước 3 ')
  await expect(newVersionButton(page)).toHaveCount(0)
  await droppingButton(page, 1).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  expect(sent.blobs).toEqual(['<title>Tên khác</title>'])
  expect(sent.commits).toEqual([
    {
      slug: 'cai-dat',
      meta: META,
      files: [listed('index.html', '<title>Tên khác</title>'), listed('kieu.css', 'h1{}')],
      baseTree: BASE.tree,
      note: 'Sửa bước 3',
    },
  ])
})

test('waits for the files of the current version before a new one can drop any', async ({ page }) => {
  const sent = await mockApi(page)
  let answer = () => {}
  const asked = new Promise<void>((resolve) => {
    answer = resolve
  })
  const onList = async () => {
    await asked
    return false
  }
  await mockExisting(page, { 'index.html': 'cũ', 'cu.png': 'ảnh cũ' }, { onList })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await expect(page.getByText('Đang xem trang hiện có những file nào…')).toBeVisible()
  await expect(newVersionButton(page)).toBeDisabled()
  // Enter in a field sends a form, whatever its button looks like.
  await page.getByLabel('Ghi chú cho phiên bản này').press('Enter')
  answer()
  await expect(page.getByText('1 file của phiên bản đang dùng sẽ không còn: "cu.png"')).toBeVisible()
  await expect(droppingButton(page, 1)).toBeEnabled()
  expect(sent.commits).toEqual([])
})

test('asks before it drops files that it cannot name', async ({ page }) => {
  const sent = await mockApi(page)
  let broken = true
  const onList = async (route: Route) => {
    if (broken) await apiError(route, 502, 'github_error')
    return broken
  }
  await mockExisting(page, { 'index.html': 'cũ', 'cu.png': 'ảnh cũ' }, { onList })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await expect(page.getByText('Chưa biết những file nào của trang sẽ mất.')).toBeVisible()
  const consent = page.getByLabel('Tôi hiểu, vẫn đăng và bỏ các file cũ không được chọn')
  await newVersionButton(page).click()
  await expect(consent).toBeFocused()
  await expect(consent).toHaveAccessibleDescription('Đánh dấu ô này nếu vẫn muốn đăng.')
  await expect(page.getByText('Cần sửa trước khi đăng: Xác nhận bỏ file cũ.')).toBeVisible()
  expect(sent.commits).toEqual([])

  // The consent was for these files: another choice asks again.
  await consent.check()
  await picker(page).setInputFiles([file('index.html', 'mới'), file('khac.css', 'a{}')])
  await expect(page.getByText(/^2 file · /)).toBeVisible()
  await expect(consent).not.toBeChecked()

  broken = false
  await page.getByRole('button', { name: 'Đọc lại danh sách' }).click()
  await expect(page.getByText('1 file của phiên bản đang dùng sẽ không còn: "cu.png"')).toBeVisible()
  await expect(consent).toBeHidden()

  broken = true
  await page.reload()
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await consent.check()
  await newVersionButton(page).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  expect(sent.commits).toHaveLength(1)
})

test('asks as well when GitHub gives only a part of the list', async ({ page }) => {
  await mockApi(page)
  await mockExisting(page, { 'index.html': 'cũ' }, { truncated: true })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await expect(page.getByText('GitHub chỉ cho xem một phần danh sách')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Đọc lại danh sách' })).toHaveCount(0)
  const consent = page.getByLabel('Tôi hiểu, vẫn đăng và bỏ các file cũ không được chọn')
  expect((await consent.locator('..').boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await newVersionButton(page).click()
  await expect(consent).toBeFocused()
})

test('starts from the newest version after a conflict, without losing files or text', async ({ page }) => {
  const sent = await mockApi(page, {
    onCommit: async (route, count) => {
      if (count > 1) return false
      await apiError(route, 409, 'page_changed')
      return true
    },
  })
  await mockExisting(page, { 'index.html': 'cũ' })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('moi.html', 'mới')])
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await page.getByLabel('Tiêu đề').fill('Cài đặt máy chủ 2027')
  await newVersionButton(page).click()
  await expect(page.getByText('Trang vừa có một phiên bản khác')).toBeVisible()

  const newer = { commit: 'd'.repeat(40), tree: 'f'.repeat(40) }
  const newerMeta = { ...META, project: 'Dự án C', title: 'Tiêu đề từ máy tính' }
  await mockExisting(page, { 'index.html': 'cũ', 'tu-may-tinh.css': 'p{}' }, { base: newer })
  await page.route('**/api/pages/cai-dat/meta', (route) => route.fulfill({ json: { meta: newerMeta, ...newer } }))
  await page.getByRole('button', { name: 'Tải phiên bản mới nhất' }).click()
  await expect(page.getByText('Phiên bản đó cũng đã sửa: Tiêu đề; form đang giữ phần bạn gõ.')).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Cài đặt máy chủ 2027')
  await expect(page.getByLabel('Dự án', { exact: true })).toHaveValue('Dự án C')
  // The files that go away are those of the newest version now.
  await expect(page.getByText('1 file của phiên bản đang dùng sẽ không còn: "tu-may-tinh.css"')).toBeVisible()
  await droppingButton(page, 1).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  expect(sent.commits[1]).toEqual({
    slug: 'cai-dat',
    meta: { ...META, project: 'Dự án C', title: 'Cài đặt máy chủ 2027' },
    files: [listed('index.html', 'mới')],
    baseTree: newer.tree,
  })
})

test('asks what another customer of a new version means, and says what the page lost', async ({ page }) => {
  const sent = await mockApi(page)
  await mockExisting(page, { 'index.html': 'cũ' })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await page.getByText('Thông tin thêm: khách hàng').click()
  await page.getByLabel('Khách hàng', { exact: true }).fill('Khách hàng D')
  const question = page.getByRole('radiogroup', {
    name: 'Khách hàng đổi từ “Khách hàng B” sang “Khách hàng D”. Thay đổi này là:',
  })
  await expect(question.getByRole('radio', { checked: true })).toHaveCount(0)
  await newVersionButton(page).click()
  await expect(page.getByText('Cần sửa trước khi đăng: Khách hàng.')).toBeVisible()
  await expect(question).toBeFocused()
  expect(sent.commits).toEqual([])
  await question.getByRole('radio', { name: 'Giao cho khách khác' }).check()
  await newVersionButton(page).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  await expect(
    page.getByText(
      'Quyền truy cập của trang về Riêng tư và dữ liệu ứng dụng đã lưu đã bị xoá; hãy đặt lại quyền nếu cần.',
    ),
  ).toBeVisible()
  expect(sent.commits).toEqual([
    {
      slug: 'cai-dat',
      meta: { ...META, customer: 'Khách hàng D' },
      files: [listed('index.html', 'mới')],
      baseTree: BASE.tree,
      customerChange: 'transfer',
      customer: { from: 'Khách hàng B', to: 'Khách hàng D' },
    },
  ])
})

/** Gives the existing page to "Khách hàng D" with the answer `answer`. */
async function giveToD(page: Page, answer: 'Giao cho khách khác' | 'Chỉ sửa tên khách') {
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await page.getByText('Thông tin thêm: khách hàng').click()
  await page.getByLabel('Khách hàng', { exact: true }).fill('Khách hàng D')
  await page.getByRole('radio', { name: answer }).check()
  await newVersionButton(page).click()
}

test('says to make the page private now when the hub could not reset its access yet', async ({ page }) => {
  await mockApi(page, { accessReset: 'pending' })
  await mockExisting(page, { 'index.html': 'cũ' })
  await giveToD(page, 'Giao cho khách khác')
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  await expect(
    page.getByText(
      'Hub chưa đặt lại được quyền truy cập: mật khẩu và link chia sẻ của khách cũ có thể vẫn mở được trang. Mở mục Quyền truy cập và đặt trang về Riêng tư ngay.',
    ),
  ).toBeVisible()
  await expect(page.getByText('Quyền truy cập của trang về Riêng tư')).toHaveCount(0)
})

test('says which answer a publish with a lost answer used when another one is chosen now', async ({ page }) => {
  const sent = await mockApi(page, {
    onCommit: async (route, count) => {
      await (count === 1 ? route.abort('connectionreset') : apiError(route, 409, 'page_changed'))
      return true
    },
  })
  await mockExisting(page, { 'index.html': 'cũ' })
  await giveToD(page, 'Giao cho khách khác')
  await expect(page.getByText('chưa rõ đã đăng xong hay chưa')).toBeVisible()
  await page.getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Lần đăng trước' })).toHaveText(
    'Lần đăng trước nhiều khả năng đã xong. Hãy mở trang để kiểm tra trước khi đăng lại. Nếu lần đó đã xong, hub đã dùng lựa chọn “Giao cho khách khác” của lần gửi trước, không phải lựa chọn đang chọn. Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.',
  )
  expect(sent.commits.map((commit) => commit.customerChange)).toEqual(['transfer', 'rename'])
})

test('publishes a corrected customer name without a word about access', async ({ page }) => {
  const sent = await mockApi(page)
  await mockExisting(page, { 'index.html': 'cũ' })
  await page.goto('/publish?slug=cai-dat')
  await picker(page).setInputFiles([file('index.html', 'mới')])
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await page.getByText('Thông tin thêm: khách hàng').click()
  await page.getByLabel('Khách hàng', { exact: true }).fill('Khách hàng B.')
  await page.getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
  await newVersionButton(page).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText('Riêng tư')
  expect(sent.commits[0]).toMatchObject({ meta: { customer: 'Khách hàng B.' }, customerChange: 'rename' })
})

test('never asks about the customer of a new page', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  await paste(page, HTML)
  await page.getByLabel('Địa chỉ').fill('doi-mat-khau')
  await fillRequired(page)
  await page.getByText('Thông tin thêm: khách hàng').click()
  await page.getByLabel('Khách hàng', { exact: true }).fill('Khách hàng D')
  await expect(page.getByText('Thay đổi này là:')).toHaveCount(0)
  await publishButton(page).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits[0]).not.toHaveProperty('customerChange')
})

test('names the fields a newer version changed when typed text comes back', async ({ page }) => {
  await mockApi(page)
  await mockExisting(page, { 'index.html': 'cũ' })
  await page.goto('/publish?slug=cai-dat')
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await page.getByLabel('Tiêu đề').fill('Cài đặt máy chủ 2027')
  const newer = { commit: 'd'.repeat(40), tree: 'f'.repeat(40) }
  const newerMeta = { ...META, project: 'Dự án C', title: 'Tiêu đề từ máy tính' }
  await mockExisting(page, { 'index.html': 'cũ' }, { base: newer })
  await page.route('**/api/pages/cai-dat/meta', (route) => route.fulfill({ json: { meta: newerMeta, ...newer } }))
  await page.reload()
  await expect(
    page.getByText(
      'Từ lần điền trước, trang đã có phiên bản mới hơn. Phiên bản đó cũng đã sửa: Tiêu đề; form đang giữ phần bạn gõ.',
    ),
  ).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Cài đặt máy chủ 2027')
  await expect(page.getByLabel('Dự án', { exact: true })).toHaveValue('Dự án C')
})

test('says when the page to update is gone or the hub has no GitHub access', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/pages/cai-dat/meta', (route) => apiError(route, 503, 'github_not_configured'))
  await page.goto('/publish?slug=cai-dat')
  await expect(page.getByRole('alert')).toHaveText('Hub chưa được nối với GitHub nên chưa ghi được nội dung.')
  await page.route('**/api/pages/cai-dat/meta', (route) => apiError(route, 404, 'page_not_found'))
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByRole('alert')).toHaveText('Trang này không còn trong repo nội dung.')
  await page.getByRole('link', { name: 'Đăng thành trang mới' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Đăng trang' })).toBeVisible()
})

test('waits out a busy GitHub and shows the progress', async ({ page }) => {
  const sent = await mockApi(page, {
    onBlob: async (route, count) => {
      if (count > 1) return false
      await apiError(route, 429, 'github_busy', { 'Retry-After': '2' })
      return true
    },
  })
  await page.goto('/publish')
  await paste(page, HTML)
  await fillRequired(page)
  await publishButton(page).click()
  await expect(page.getByText('GitHub hoặc mạng đang bận, tự thử lại sau 2 giây.')).toBeVisible()
  const bar = page.getByRole('progressbar', { name: 'Đang đăng trang' })
  await expect(bar).toHaveAttribute('aria-valuetext', /^0\/1 file · 0 B/)
  await expect(page.getByLabel('Tiêu đề')).toBeDisabled()
  await expect(published(page)).toBeVisible()
  expect(sent.blobs).toEqual([HTML])
  expect(sent.commits).toHaveLength(1)
})

test('cancels at once while waiting; the next try starts over', async ({ page }) => {
  let busy = true
  const sent = await mockApi(page, {
    onBlob: async (route) => {
      if (busy) await apiError(route, 429, 'github_busy', { 'Retry-After': '60' })
      return busy
    },
  })
  await page.goto('/publish')
  await paste(page, HTML)
  await fillRequired(page)
  await publishButton(page).click()
  await expect(page.getByText('tự thử lại sau 60 giây')).toBeVisible()
  await page.getByRole('button', { name: 'Huỷ' }).click()
  await expect(page.getByText('Đã huỷ. Chưa có gì được đăng.')).toBeVisible()
  expect(sent).toEqual({ blobs: [], commits: [] })

  busy = false
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(published(page)).toBeVisible()
  expect(sent.commits).toHaveLength(1)
})

test('keeps the form through errors and explains each one', async ({ page }) => {
  const failures = [
    [409, 'commit_refused', 'GitHub không cho hub ghi vào nhánh main của repo nội dung, nên chưa có gì thay đổi.'],
    [409, 'head_moved', 'Repo nội dung đang có thay đổi khác cùng lúc.'],
    [400, 'invalid_site', 'Máy chủ từ chối danh sách file.'],
    [401, 'unauthorized', 'Phiên đăng nhập đã hết hạn.'],
    [409, 'slug_taken', 'Địa chỉ này vừa được một trang khác dùng.'],
  ] as const
  const sent = await mockApi(page, {
    onCommit: async (route, count) => {
      const failure = failures[count - 1]
      if (!failure) return false
      await apiError(route, failure[0], failure[1])
      return true
    },
  })
  await page.goto('/publish')
  await paste(page, HTML)
  await fillRequired(page)
  await publishButton(page).click()
  for (const [, code, message] of failures) {
    await expect(page.getByText(message)).toBeVisible()
    await expect(page.getByLabel('Tiêu đề')).toHaveValue('Hướng dẫn đổi mật khẩu')
    await expect(page.getByLabel('Mã HTML')).toHaveValue(HTML)
    if (code === 'unauthorized') {
      await expect(page.getByRole('link', { name: 'Đăng nhập lại (tab mới)' })).toHaveAttribute('target', '_blank')
    }
    if (code === 'slug_taken') await page.getByLabel('Địa chỉ').fill('dia-chi-khac')
    await page.getByRole('button', { name: 'Thử lại' }).click()
  }
  await expect(published(page)).toBeVisible()
  expect(sent.commits.map((commit) => commit.slug)).toEqual([
    ...Array(5).fill('huong-dan-doi-mat-khau'),
    'dia-chi-khac',
  ])
})

// The hub answers `github_error` too when it moved `main` and could not find out whether that worked.
for (const [name, lose] of [
  ['the answer to the commit got lost', (route: Route) => route.abort('connectionreset')],
  ['the hub does not know whether GitHub has the commit', (route: Route) => apiError(route, 502, 'github_error')],
] as const) {
  test(`does not say "not published" when ${name}`, async ({ page }) => {
    await mockApi(page, {
      onCommit: async (route, count) => {
        if (count === 1) await lose(route)
        else await apiError(route, 409, 'slug_taken')
        return true
      },
    })
    await page.goto('/publish')
    await paste(page, HTML)
    await fillRequired(page)
    await publishButton(page).click()
    await expect(page.getByText('chưa rõ đã đăng xong hay chưa')).toBeVisible()
    await page.getByRole('button', { name: 'Thử lại' }).click()
    await expect(page.getByText('Lần đăng trước nhiều khả năng đã xong.')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Xem trang (tab mới)' })).toHaveAttribute(
      'href',
      '/pages/huong-dan-doi-mat-khau',
    )

    // Another address that is taken belongs to somebody else: no answer of ours was lost there.
    await page.getByLabel('Địa chỉ').fill('trang-nguoi-khac')
    await expect(page.getByRole('link', { name: 'Xem trang (tab mới)' })).toHaveAttribute(
      'href',
      '/pages/huong-dan-doi-mat-khau',
    )
    await page.getByRole('button', { name: 'Thử lại' }).click()
    await expect(page.getByText('Địa chỉ này vừa được một trang khác dùng.')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Xem trang (tab mới)' })).toHaveCount(0)
  })
}

test('sends nothing without a network and says so, also when it goes away after the files', async ({
  page,
  context,
}) => {
  const sent = await mockApi(page, {
    // The device says it lost the network while the file goes up: only what it says matters here.
    onBlob: async () => {
      await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }))
      return false
    },
  })
  await page.goto('/publish')
  await paste(page, HTML)
  await fillRequired(page)
  await context.setOffline(true)
  await publishButton(page).click()
  const alert = page.getByRole('alert').filter({ hasText: 'chưa gửi' })
  await expect(alert).toHaveText('Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.')
  expect(sent).toEqual({ blobs: [], commits: [] })

  await context.setOffline(false)
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'chưa đăng gì' })).toHaveText(
    'Mất mạng sau khi gửi file nên chưa đăng gì. Kiểm tra mạng rồi thử lại.',
  )
  expect(sent.blobs).toHaveLength(1)
  expect(sent.commits).toEqual([])
})

test('does not leave the hub to open a new page without a network', async ({ page, context }) => {
  await mockApi(page)
  const deploy = await mockDeploy(page)
  deploy.status = 'live'
  const result = await publishPasted(page)
  const open = result.getByRole('link', { name: 'Mở trang' })
  await expect(open).toBeVisible()
  await context.setOffline(true)
  await open.click()
  await expect(result.getByRole('alert')).toHaveText(
    'Không có kết nối mạng nên chưa mở được trang: mở trang cần có mạng.',
  )
  await expect(page).toHaveURL(/\/publish$/)
  await context.setOffline(false)
})

test('stops waiting for a new page that does not reach the catalog', async ({ page }) => {
  await page.clock.install()
  await mockApi(page)
  let requests = 0
  await page.route('**/api/pages', (route) => {
    requests += 1
    return route.fulfill({ json: { pages: [ENTRY] } })
  })
  await page.goto('/publish')
  await paste(page, HTML)
  await page.clock.runFor(1_000)
  await fillRequired(page)
  await publishButton(page).click()
  const status = page.getByRole('region', { name: 'Đã đăng trang' }).getByRole('status').last()
  await expect(status).toHaveText('Đang chờ trang hiện trong danh mục…')
  await page.clock.runFor(61_000)
  await expect(status).toContainText('Trang chưa hiện trong danh mục.')
  const asked = requests
  await page.clock.runFor(120_000)
  expect(requests).toBe(asked)
})

test('asks before leaving while a page is being sent', async ({ page }) => {
  await mockApi(page, {
    onBlob: async (route) => {
      await apiError(route, 429, 'github_busy', { 'Retry-After': '60' })
      return true
    },
  })
  await page.goto('/publish')
  await paste(page, HTML)
  await fillRequired(page)
  await publishButton(page).click()
  await expect(page.getByText('tự thử lại sau 60 giây')).toBeVisible()
  const asked: string[] = []
  page.once('dialog', async (dialog) => {
    asked.push(dialog.message())
    await dialog.dismiss()
  })
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect.poll(() => asked).toEqual([expect.stringContaining('Trang chưa đăng xong.')])
  await expect(page.getByText('tự thử lại sau 60 giây')).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toBeVisible()
})

test('keeps typed text across a reload, but not the pasted page', async ({ page }) => {
  await mockApi(page)
  await page.goto('/publish')
  await paste(page, HTML)
  await page.getByLabel('Địa chỉ').fill('doi-mat-khau')
  await fillRequired(page)
  await page.reload()
  await expect(page.getByText('Đã giữ lại thông tin bạn đang điền.')).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Hướng dẫn đổi mật khẩu')
  await expect(page.getByLabel('Địa chỉ')).toHaveValue('doi-mat-khau')
  await expect(page.getByLabel('Loại trang')).toHaveValue('guide')
  await expect(page.getByText('Từ lần điền trước')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain('<h1>')
  await page.getByRole('button', { name: 'Xoá và điền lại' }).click()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('')
  await page.reload()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('')
  await expect(page.getByText('Đã giữ lại thông tin')).toBeHidden()
})

test('cannot turn on data sync for a new page, and says why', async ({ page }) => {
  await mockApi(page)
  await page.goto('/publish')
  await page.getByText('Nâng cao: file mở đầu tiên').click()
  const sync = page.getByLabel('Đồng bộ dữ liệu trình duyệt')
  await expect(sync).toBeDisabled()
  await expect(sync).toHaveAccessibleDescription(
    /^Chưa bật được từ hub: hub chưa có cách chọn những dữ liệu không được đồng bộ\./,
  )
  // Task numbers mean nothing to the owner.
  await expect(page.getByRole('main')).not.toContainText(/T\d\.\d/)
})

const height = async (control: Locator) => (await control.boundingBox())?.height ?? 0

test('works by keyboard, at touch size and without sideways scrolling', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/publish')
  await expect(page.getByRole('radio', { name: 'Chọn file' })).toBeChecked()
  expect(await height(page.getByText('Chọn file hoặc .zip'))).toBeGreaterThanOrEqual(44)
  expect(await height(page.getByText('Chọn thư mục'))).toBeGreaterThanOrEqual(44)
  await page.getByRole('radio', { name: 'Chọn file' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: 'Dán HTML' })).toBeChecked()
  await page.getByLabel('Mã HTML').focus()
  const long = 'x'.repeat(150)
  await page.keyboard.insertText(`<title>${long}</title><p>${long.repeat(3)}</p>`)
  for (const summary of ['Thông tin thêm', 'Nâng cao']) {
    await page.locator('summary', { hasText: summary }).focus()
    await page.keyboard.press('Enter')
  }
  await page.getByLabel('Khách hàng').fill(long)
  await publishButton(page).click()
  for (const control of [
    page.getByLabel('Tiêu đề'),
    page.getByLabel('Địa chỉ'),
    page.getByLabel('Loại trang'),
    page.getByLabel('Trạng thái'),
    page.getByLabel('Dự án', { exact: true }),
    page.getByLabel('Khách hàng'),
    page.getByLabel('Ngày xác minh'),
    page.getByLabel('File mở đầu tiên'),
    page.getByText('Ứng dụng một trang (SPA)'),
    page.getByText('Dán HTML'),
    page.getByRole('button', { name: 'Dán từ bộ nhớ tạm' }),
    page.locator('summary', { hasText: 'Thông tin thêm' }),
    publishButton(page),
  ]) {
    expect(await height(control)).toBeGreaterThanOrEqual(44)
  }
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
  expect(sent.commits).toEqual([])
})
