// The owner's journey through the real SPA, hub Worker and gate on one database. Nothing is mocked in the browser: only
// GitHub and the Cloudflare deploy are fakes, inside the server (apps/hub/worker/demo). Every test makes its own page,
// so they can run at the same time.
import { randomInt } from 'node:crypto'
import { type APIRequestContext, type Browser, expect, type Page, test } from '@playwright/test'
import { zipSync } from 'fflate'
import { SAMPLE_PAGES, SAMPLE_PASSWORD, SAMPLE_PASSWORD_SLUG } from '../apps/hub/worker/demo/sample-pages.ts'
import { type HubFetch, publishPage } from '../packages/shared/src/publish-client.ts'
import { FULLSTACK_ORIGIN, pageOrigin } from './fullstack/constants.ts'

// On a busy Windows machine Chromium sometimes never sends a navigation; failing early leaves time to run the test again.
test.use({ baseURL: FULLSTACK_ORIGIN, navigationTimeout: 30_000 })
test.setTimeout(150_000)

/** The hub looks for the end of a deploy every 10 s. */
const DEPLOY_TIMEOUT = 45_000
/** The gate may remember a rule for 30 s. */
const RULE_TIMEOUT = 60_000

const PROJECT = 'Dự án thử'
const PRIVATE_TEXT = 'Nội dung riêng của trang.'
/** 1 × 1 pixel. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

const htmlPage = (title: string, content: string, head = '') => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>${title}</title>
${head}</head>
<body>
<h1>${title}</h1>
<p>${content}</p>
</body>
</html>
`

const newSlug = (name: string) => `${name}-${randomInt(36 ** 5).toString(36)}`
/** Sign-ins and passwords are limited per address, and every test here comes from the same one. */
const ownAddress = () => ({ 'CF-Connecting-IP': `198.18.${randomInt(256)}.${randomInt(256)}` })

/** A browser of somebody else. */
async function newVisitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: ownAddress() })
  return context.newPage()
}

const signInButton = (page: Page) => page.getByRole('button', { name: 'Đăng nhập bằng GitHub' })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })

async function signIn(page: Page): Promise<void> {
  await page.context().setExtraHTTPHeaders(ownAddress())
  const signInOnce = async () => {
    await page.goto('/')
    await signInButton(page).click()
    await page.waitForURL((url) => url.pathname === '/' || url.searchParams.has('error'))
  }
  await signInOnce()
  // The database is empty at first: of two tests that sign in at the same moment only one can make the owner's account.
  if (new URL(page.url()).searchParams.get('error') === 'unable_to_create_user') await signInOnce()
  await expect(heading(page, 'Danh mục')).toBeVisible()
}

/** Publishes a page over the API, the way the CLI does, with the owner's cookies or an API token. */
async function publish(
  request: APIRequestContext,
  { slug, title, token }: { slug: string; title: string; token?: string },
): Promise<void> {
  const credentials: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : { Origin: FULLSTACK_ORIGIN }
  const hub: HubFetch = async (path, init = {}) => {
    const response = await request.fetch(FULLSTACK_ORIGIN + path, {
      method: init.method,
      headers: { ...init.headers, ...credentials },
      data: init.body,
    })
    return {
      ok: response.ok(),
      status: response.status(),
      headers: { get: (name) => response.headers()[name.toLowerCase()] ?? null },
      json: () => response.json(),
    }
  }
  const bytes = new TextEncoder().encode(htmlPage(title, PRIVATE_TEXT))
  await publishPage({
    hub,
    slug,
    meta: {
      title,
      type: 'note',
      project: PROJECT,
      status: 'active',
      tags: [],
      entry: 'index.html',
      spa: false,
      sync: false,
    },
    files: [{ path: 'index.html', size: bytes.byteLength, read: async () => bytes }],
    base: null,
  })
}

/** Publishes a page over the API, waits until it is deployed and opens its screen in the hub. */
async function deployedPage(page: Page, name: string, title: string): Promise<string> {
  const slug = newSlug(name)
  await publish(page.request, { slug, title })
  const status = async () => {
    const answer = await page.request.get(`/api/pages/${slug}/versions`)
    return ((await answer.json()) as { versions: { deployStatus: string }[] }).versions[0]?.deployStatus
  }
  await expect.poll(status, { timeout: DEPLOY_TIMEOUT }).toBe('live')
  await page.goto(`/pages/${slug}`)
  await expect(heading(page, title)).toBeVisible()
  return slug
}

const versions = (page: Page) => page.getByRole('region', { name: 'Phiên bản' }).getByRole('listitem')
const expectRunning = (page: Page, version: RegExp) =>
  expect(versions(page).filter({ hasText: version }).getByText('Đang chạy', { exact: true })).toBeVisible({
    timeout: DEPLOY_TIMEOUT,
  })

async function fillRequiredMeta(page: Page, slug: string): Promise<void> {
  await page.getByLabel('Địa chỉ').fill(slug)
  await page.getByLabel('Loại').selectOption({ label: 'Hướng dẫn' })
  await page.getByLabel('Dự án').fill(PROJECT)
}

async function chooseLevel(page: Page, level: string): Promise<void> {
  await page.getByText('Đổi mức truy cập').click()
  await page.getByRole('radio', { name: level }).check()
}

/** A link or a token, which the hub shows once. */
async function secretIn(page: Page, group: string): Promise<string> {
  const code = page.getByRole('group', { name: group }).locator('code')
  await expect(code).not.toBeEmpty()
  return (await code.textContent()) ?? ''
}

/** Reloads until the gate has noticed the change. */
async function expectAfterReload(page: Page, name: string, status: number): Promise<void> {
  await expect(async () => {
    const response = await page.reload()
    expect(response?.status()).toBe(status)
    await expect(heading(page, name)).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: RULE_TIMEOUT })
}

test('signs in with one press, finds a page without accents and opens it', async ({ page, browser }) => {
  const origin = pageOrigin('kiem-tra-may-chu')
  const title = 'Kiểm tra máy chủ buổi sáng'
  await signIn(page)
  await page.getByLabel('Tìm trang').fill('may chu')
  await expect(page.getByRole('article')).toHaveCount(1)
  await page.getByRole('link', { name: title, exact: true }).click()
  await expect(page).toHaveURL(`${origin}/`)
  await expect(heading(page, title)).toBeVisible()
  const cookies = await page.context().cookies(origin)
  expect(cookies).toMatchObject([{ name: '__Host-dh', httpOnly: true, secure: true, sameSite: 'Lax' }])

  // Anybody else at the same address has to sign in first, and then lands on the page.
  const visitor = await newVisitor(browser)
  await visitor.goto(origin)
  await expect(visitor).toHaveURL(/^http:\/\/localhost:\d+\/login\?next=/)
  await expect(visitor.getByText('Trang bạn vừa mở chỉ dành cho chủ sở hữu.')).toBeVisible()
  await signInButton(visitor).click()
  await expect(visitor).toHaveURL(`${origin}/`)
  await expect(heading(visitor, title)).toBeVisible()
  await visitor.context().close()
})

test('opens every sample page from the hub without an error', async ({ page, browser }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await signIn(page)
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  for (const { slug, meta } of SAMPLE_PAGES) {
    await page.goto(`/go/${slug}`)
    await expect(page).toHaveURL(`${pageOrigin(slug)}/`)
    await expect(heading(page, meta.title)).toBeVisible()
  }
  expect(errors).toEqual([])

  const reader = await newVisitor(browser)
  await reader.goto(pageOrigin('vuon-rau'))
  await reader.getByRole('link', { name: 'Xem lịch chăm sóc' }).click()
  await expect(heading(reader, 'Lịch chăm sóc')).toBeVisible()
  await reader.goto(pageOrigin(SAMPLE_PASSWORD_SLUG))
  await reader.getByLabel('Mật khẩu').fill(SAMPLE_PASSWORD)
  await reader.getByRole('button', { name: 'Mở trang' }).click()
  await expect(heading(reader, 'Sổ tay nhân sự mới')).toBeVisible()
  await reader.context().close()
})

test('publishes pasted HTML twice, compares the versions and restores the first', async ({ page }) => {
  const slug = newSlug('dan-html')
  const title = `Trang dán ${slug}`
  await signIn(page)
  await page.getByRole('link', { name: 'Đăng trang' }).click()
  await page.getByText('Dán HTML', { exact: true }).click()
  await page.getByLabel('Mã HTML').fill(htmlPage(title, 'Nội dung bản một.'))
  await expect(page.getByLabel('Tiêu đề')).toHaveValue(title)
  await fillRequiredMeta(page, slug)
  await page.getByRole('button', { name: 'Đăng trang', exact: true }).click()
  await expect(heading(page, 'Đã đăng trang')).toBeVisible()
  // The screen follows the deploy by itself and offers the page once it runs.
  const result = page.getByRole('region', { name: 'Đã đăng trang' })
  await expect(result).toContainText('Đang đưa lên mạng')
  await expect(result.getByRole('link', { name: 'Mở trang' })).toHaveCount(0)
  await expect(result).toContainText('Trang đang chạy phiên bản này.', { timeout: DEPLOY_TIMEOUT })
  await result.getByRole('link', { name: 'Mở trang' }).click()
  await expect(page).toHaveURL(`${pageOrigin(slug)}/`)
  await expect(page.getByText('Nội dung bản một.')).toBeVisible()

  await page.goto(`/pages/${slug}`)
  await page.getByRole('link', { name: 'Đăng phiên bản mới' }).click()
  await page.getByText('Dán HTML', { exact: true }).click()
  await page.getByLabel('Mã HTML').fill(htmlPage(title, 'Nội dung bản hai.'))
  await page.getByLabel('Ghi chú cho phiên bản này').fill('sửa câu mở đầu')
  await page.getByRole('button', { name: 'Đăng phiên bản mới' }).click()
  await expect(heading(page, 'Đã đăng phiên bản mới')).toBeVisible()
  await page.getByRole('link', { name: 'Xem thông tin trang' }).click()
  await expect(versions(page)).toHaveCount(2)
  await expect(versions(page).first().getByText('Đang đưa lên mạng')).toBeVisible()
  // Until the new version is deployed, visitors get the old one.
  await expect(versions(page).last().getByText('Đang chạy', { exact: true })).toBeVisible()
  await expectRunning(page, /sửa câu mở đầu/)

  await page.getByRole('link', { name: /^So sánh với bản trước: .*sửa câu mở đầu/ }).click()
  await expect(heading(page, 'File khác nhau (1)')).toBeVisible()
  const difference = page.getByRole('region', { name: /^Khác biệt của / })
  await expect(difference).toContainText('Nội dung bản một.')
  await expect(difference).toContainText('Nội dung bản hai.')
  await expect(page.getByText('Thêm 1 dòng, bớt 1 dòng.')).toBeVisible()

  await page.getByRole('link', { name: title }).click()
  await page.getByRole('button', { name: /^Khôi phục: / }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Khôi phục' }).click()
  await expect(versions(page)).toHaveCount(3)
  await expect(page.getByText(/^Đã khôi phục: trang đang chạy nội dung của bản /)).toBeVisible({
    timeout: DEPLOY_TIMEOUT,
  })
  await page.getByRole('link', { name: 'Mở trang' }).click()
  await expect(page.getByText('Nội dung bản một.')).toBeVisible()
})

test('publishes several files with a picture, then a zip', async ({ page }) => {
  const slug = newSlug('nhieu-file')
  const title = `Trang nhiều file ${slug}`
  const site = {
    'index.html': Buffer.from(
      htmlPage(title, '<img src="anh.png" alt="Ảnh mẫu">', '<link rel="stylesheet" href="style.css">\n'),
    ),
    'style.css': Buffer.from('h1 { color: rgb(1, 2, 3); }\n'),
    'anh.png': PNG,
  }
  await signIn(page)
  await page.goto('/publish')
  const picker = page.getByLabel('Chọn file hoặc .zip')
  await picker.setInputFiles(
    Object.entries(site).map(([name, buffer]) => ({ name, mimeType: 'application/octet-stream', buffer })),
  )
  const chosen = page.getByRole('list', { name: 'Các file đã chọn' }).getByRole('listitem')
  await expect(chosen).toHaveCount(3)
  await expect(page.getByLabel('Tiêu đề')).toHaveValue(title)
  await fillRequiredMeta(page, slug)
  await page.getByRole('button', { name: 'Đăng trang', exact: true }).click()
  await expect(heading(page, 'Đã đăng trang')).toBeVisible()
  await page.getByRole('link', { name: 'Xem thông tin trang' }).click()
  await expectRunning(page, /Đăng từ hub/)
  await page.getByRole('link', { name: 'Mở trang' }).click()
  await expect(heading(page, title)).toHaveCSS('color', 'rgb(1, 2, 3)')
  const picture = page.getByRole('img', { name: 'Ảnh mẫu' })
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)

  // The zip is unpacked by a Web Worker, here under the CSP of the production build.
  const zip = zipSync({ ...site, 'them/trang-con.html': Buffer.from(htmlPage('Trang con', 'Đến từ file zip.')) })
  await page.goto(`/publish?slug=${slug}`)
  await picker.setInputFiles({ name: 'trang.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) })
  await expect(chosen).toHaveCount(4)
  await page.getByLabel('Ghi chú cho phiên bản này').fill('thêm trang con')
  await page.getByRole('button', { name: 'Đăng phiên bản mới' }).click()
  await expect(heading(page, 'Đã đăng phiên bản mới')).toBeVisible()
  await page.getByRole('link', { name: 'Xem thông tin trang' }).click()
  await expectRunning(page, /thêm trang con/)
  await page.goto(`${pageOrigin(slug)}/them/trang-con.html`)
  await expect(page.getByText('Đến từ file zip.')).toBeVisible()
})

test('edits the metadata and archives the page', async ({ page }) => {
  await signIn(page)
  const slug = await deployedPage(page, 'sua-meta', 'Trang chờ sửa')
  const title = `Trang đã sửa ${slug}`
  await page.getByRole('button', { name: 'Sửa thông tin' }).click()
  await page.getByLabel('Tiêu đề').fill(title)
  await page.getByLabel('Thẻ').fill('thử nghiệm, đã sửa')
  await page.getByLabel('Mô tả ngắn').fill('Mô tả mới của trang.')
  await page.getByRole('button', { name: 'Lưu thông tin' }).click()
  await expect(page.getByText(/^Đã lưu\. Đang đưa lên mạng/)).toBeVisible()
  await expect(heading(page, title)).toBeVisible()
  await page.getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(page.getByText(/^Đã lưu trữ\./)).toBeVisible()

  // From the server, not from what the screen remembers.
  await page.reload()
  await expect(heading(page, title)).toBeVisible()
  await expect(page.getByText('thử nghiệm, đã sửa')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Bỏ lưu trữ' })).toBeVisible()
  await expect(versions(page)).toHaveCount(3)
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await page.getByLabel('Tìm trang').fill(`da sua ${slug}`)
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('article')).toContainText('Lưu trữ')
})

test('a page password lets a visitor in, and only the right one', async ({ page, browser }) => {
  const password = 'mot-mat-khau-thu'
  await signIn(page)
  const slug = await deployedPage(page, 'mat-khau', 'Trang có mật khẩu')
  await chooseLevel(page, 'Mật khẩu')
  await page.getByLabel('Mật khẩu tự đặt').fill(password)
  await page.getByRole('button', { name: 'Đặt mật khẩu này' }).click()
  await expect(page.getByRole('group', { name: 'Mật khẩu của trang' })).toContainText(password)

  const visitor = await newVisitor(browser)
  await visitor.goto(pageOrigin(slug))
  await expect(heading(visitor, 'Nhập mật khẩu để mở trang')).toBeVisible()
  await visitor.getByLabel('Mật khẩu').fill('sai-mat-khau-roi')
  await visitor.getByRole('button', { name: 'Mở trang' }).click()
  await expect(visitor.getByRole('alert')).toHaveText('Mật khẩu không đúng. Bạn kiểm tra rồi nhập lại nhé.')
  await visitor.getByLabel('Mật khẩu').fill(password)
  await visitor.getByRole('button', { name: 'Mở trang' }).click()
  await expect(visitor.getByText(PRIVATE_TEXT)).toBeVisible()
  await visitor.reload()
  await expect(visitor.getByText(PRIVATE_TEXT)).toBeVisible()
  await visitor.context().close()
})

test('a share link opens the page until it is revoked', async ({ page, browser }) => {
  await signIn(page)
  const slug = await deployedPage(page, 'chia-se', 'Trang chia sẻ')
  await chooseLevel(page, 'Link chia sẻ')
  await page.getByRole('button', { name: 'Áp dụng' }).click()
  await page.getByLabel('Gửi cho ai').fill('Người đọc thử')
  await page.getByRole('button', { name: 'Tạo link' }).click()
  const url = await secretIn(page, 'Link đã tạo')

  const reader = await newVisitor(browser)
  await reader.goto(url)
  await expect(reader.getByText(PRIVATE_TEXT)).toBeVisible()
  // The token is gone from the address bar, and the cookie opens the page from now on.
  await expect(reader).toHaveURL(`${pageOrigin(slug)}/`)
  await reader.reload()
  await expect(reader.getByText(PRIVATE_TEXT)).toBeVisible()

  await page.reload()
  await expect(page.getByRole('list', { name: 'Link còn hạn' })).toContainText('đã dùng 1 lần')
  await page.getByRole('button', { name: 'Thu hồi Người đọc thử' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Thu hồi' }).click()
  await expect(page.getByText('Không có link nào còn hạn.')).toBeVisible()
  await expectAfterReload(reader, 'Không mở được trang', 403)
  expect((await reader.goto(url))?.status()).toBe(403)
  await reader.context().close()
})

test('a corrected customer name keeps the share link, another customer ends it', async ({ page, browser }) => {
  await signIn(page)
  const slug = await deployedPage(page, 'doi-khach', 'Trang đổi khách')
  await chooseLevel(page, 'Link chia sẻ')
  await page.getByRole('button', { name: 'Áp dụng' }).click()
  await page.getByLabel('Gửi cho ai').fill('Người đọc thử')
  await page.getByRole('button', { name: 'Tạo link' }).click()
  const url = await secretIn(page, 'Link đã tạo')
  const reader = await newVisitor(browser)
  await reader.goto(url)
  await expect(reader.getByText(PRIVATE_TEXT)).toBeVisible()

  const access = async () => {
    const answer = await page.request.get(`/api/pages/${slug}/access`)
    return (await answer.json()) as { visibility: string; links: { revokedAt: string | null }[] }
  }
  /** The push of a version reaches the hub before its deploy ends: the hub has compared the catalog with it by then. */
  const deployed = (count: number) =>
    expect
      .poll(
        async () => {
          const answer = await page.request.get(`/api/pages/${slug}/versions`)
          const { versions } = (await answer.json()) as { versions: { deployStatus: string }[] }
          return `${versions.length} ${versions[0]?.deployStatus}`
        },
        { timeout: DEPLOY_TIMEOUT },
      )
      .toBe(`${count} live`)
  /** Saves another customer with this answer and waits until its version is deployed. */
  const changeCustomer = async (customer: string, answer: string, saved: RegExp, count: number) => {
    await page.getByRole('button', { name: 'Sửa thông tin' }).click()
    await page.getByLabel('Khách hàng', { exact: true }).fill(customer)
    await page.getByRole('radio', { name: answer }).check()
    await page.getByRole('button', { name: 'Lưu thông tin' }).click()
    await expect(page.getByText(saved)).toBeVisible()
    await deployed(count)
  }

  await changeCustomer('Khách hàng thử', 'Chỉ sửa tên khách', /^Đã lưu\./, 2)
  expect(await access()).toMatchObject({ visibility: 'link', links: [{ revokedAt: null }] })
  await reader.reload()
  await expect(reader.getByText(PRIVATE_TEXT)).toBeVisible()

  await changeCustomer('Khách hàng khác', 'Giao cho khách khác', /^Đã lưu\. Quyền truy cập của trang về Riêng tư/, 3)
  expect(await access()).toMatchObject({ visibility: 'private', links: [{ revokedAt: expect.any(String) }] })
  await expect(async () => {
    await reader.goto(url)
    await expect(reader.getByText(PRIVATE_TEXT)).toBeHidden({ timeout: 2_000 })
  }).toPass({ timeout: RULE_TIMEOUT })
  await reader.context().close()
})

test('a page that is taken down is gone for everyone until it is put back', async ({ page, browser }) => {
  const title = 'Trang sẽ gỡ'
  await signIn(page)
  const slug = await deployedPage(page, 'go-trang', title)
  await chooseLevel(page, 'Công khai')
  await page.getByRole('button', { name: 'Áp dụng' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Để công khai' }).click()
  await expect(page.getByRole('button', { name: 'Áp dụng' })).toBeHidden()

  const ownerTab = await page.context().newPage()
  await ownerTab.goto(`/go/${slug}`)
  await expect(heading(ownerTab, title)).toBeVisible()
  const reader = await newVisitor(browser)
  await reader.goto(pageOrigin(slug))
  await expect(heading(reader, title)).toBeVisible()

  await page.getByRole('button', { name: 'Gỡ trang' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Gỡ trang' }).click()
  await expect(page.getByText('Trang đã được gỡ', { exact: true })).toBeVisible()
  await expectAfterReload(reader, 'Trang đã được gỡ', 410)
  await expectAfterReload(ownerTab, 'Trang đã được gỡ', 410)
  expect((await ownerTab.goto(`/go/${slug}`))?.status()).toBe(410)

  await page.getByRole('button', { name: 'Đặt trang trở lại' }).click()
  await expect(page.getByRole('button', { name: 'Gỡ trang' })).toBeVisible()
  await expect(async () => {
    await ownerTab.goto(`/go/${slug}`)
    await expect(heading(ownerTab, title)).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: RULE_TIMEOUT })
  // Put back at the private level: the reader is asked to sign in.
  await reader.goto(pageOrigin(slug))
  await expect(signInButton(reader)).toBeVisible()
  await reader.context().close()
})

test('an API token publishes a page until it is revoked', async ({ page, playwright }) => {
  const name = newSlug('may-tinh')
  const slug = newSlug('tu-token')
  await signIn(page)
  await page.getByRole('link', { name: 'Cài đặt' }).click()
  await page.getByLabel('Tên token').fill(name)
  await page.getByRole('checkbox', { name: 'Đăng và sửa trang' }).check()
  await page.getByRole('button', { name: 'Tạo token' }).click()
  const token = await secretIn(page, 'Token đã tạo')

  // A program on another computer: no cookie and no Origin.
  const program = await playwright.request.newContext()
  const title = `Trang từ token ${slug}`
  await publish(program, { slug, title, token })
  await page.goto(`/pages/${slug}`)
  await expect(heading(page, title)).toBeVisible()

  await page.goto('/settings')
  await page.getByRole('button', { name: `Thu hồi ${name}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Thu hồi' }).click()
  await expect(page.getByRole('button', { name: `Thu hồi ${name}` })).toBeHidden()
  const refused = await program.post(`${FULLSTACK_ORIGIN}/api/publish/blobs`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { content: 'YQ==', encoding: 'base64' },
  })
  expect(refused.status()).toBe(401)
  expect(await refused.json()).toMatchObject({ error: { code: 'invalid_token' } })
  await program.dispose()
})

// A list loaded a moment ago counts as fresh (versionsQuery), so a change has to ask for it again.
test('the list of versions shows the one that was just published', async ({ page }) => {
  await signIn(page)
  const slug = await deployedPage(page, 'danh-sach', 'Trang vừa đăng lại')
  await expect(versions(page)).toHaveCount(1)
  await page.getByRole('link', { name: 'Đăng phiên bản mới' }).click()
  await page.getByText('Dán HTML', { exact: true }).click()
  await page.getByLabel('Mã HTML').fill(htmlPage('Trang vừa đăng lại', `Bản mới của ${slug}.`))
  await page.getByRole('button', { name: 'Đăng phiên bản mới' }).click()
  await page.getByRole('link', { name: 'Xem thông tin trang' }).click()
  await expect(versions(page)).toHaveCount(2)
})

test('the list of versions shows the one made by saving the metadata', async ({ page }) => {
  await signIn(page)
  await deployedPage(page, 'danh-sach', 'Trang vừa sửa')
  await expect(versions(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Sửa thông tin' }).click()
  await page.getByLabel('Mô tả ngắn').fill('Mô tả mới của trang.')
  await page.getByRole('button', { name: 'Lưu thông tin' }).click()
  await expect(page.getByText(/^Đã lưu\. Đang đưa lên mạng/)).toBeVisible()
  await expect(versions(page)).toHaveCount(2)
})

test('the list of versions shows the one made by archiving the page', async ({ page }) => {
  await signIn(page)
  await deployedPage(page, 'danh-sach', 'Trang vừa lưu trữ')
  await expect(versions(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(page.getByText(/^Đã lưu trữ\./)).toBeVisible()
  await expect(versions(page)).toHaveCount(2)
})
