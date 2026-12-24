import { createHash, randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test'
import { zipSync } from 'fflate'
import { type HubFetch, publishPage } from '../packages/shared/src/publish-client.ts'
import { syncExcludeAttribute } from '../packages/shared/src/sync-exclude.ts'
import { FULLSTACK_ORIGIN, pageOrigin } from './fullstack/constants.ts'
import { note, pushNow, recordSyncEvents, saveNote, waitForSyncEvent } from './sync/helpers.ts'

// Bringing the data of a page back from a backup (issue #64). First the screen, with a small in-memory double of the hub
// and invented data; the Worker's side is covered by apps/hub/worker/routes/snapshots-import.test.ts. At the end the
// whole way with the real hub, gate and sync.js.

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const section = (page: Page) => page.getByRole('region', { name: 'Dữ liệu đã lưu' })
const saved = (page: Page) => section(page).getByRole('list', { name: 'Các bản dữ liệu' }).getByRole('listitem')
const found = (page: Page) =>
  section(page).getByRole('list', { name: 'Các bản trong file sao lưu' }).getByRole('listitem')
const importButton = (page: Page) => found(page).getByRole('button', { name: /^Nạp bản này/ })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Nạp bản này?' })
const confirm = (page: Page) => dialog(page).getByRole('button', { name: 'Nạp', exact: true })
const alert = (within: Locator) => within.getByRole('alert').filter({ hasText: /./ })

type Upload = string | { name: string; mimeType: string; buffer: Buffer }
async function pick(page: Page, files: Upload | Exclude<Upload, string>[]): Promise<void> {
  const summary = section(page).getByText('Nạp từ bản sao lưu', { exact: true })
  const input = section(page).getByLabel('Chọn file sao lưu')
  if (!(await input.isVisible())) await summary.click()
  await input.setInputFiles(files)
}

test.describe('with a double of the hub', () => {
  const SLUG = 'so-tay'
  const ENTRY = {
    slug: SLUG,
    title: 'Sổ tay vận hành',
    type: 'app',
    project: 'Dự án A',
    customer: 'Khách A',
    status: 'active',
    summary: null,
    tags: [],
    appliesTo: null,
    verifiedAt: null,
    searchText: 'so tay van hanh',
    visibility: 'private',
    deployStatus: 'live',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
  const payloadOf = (entries: [string, string][]) => JSON.stringify({ v: 1, localStorage: entries, indexedDB: [] })
  const PAYLOAD = payloadOf([
    ['ghi-chú', 'Đã kiểm tra ổ đĩa. '.repeat(20_000)],
    ['mã-pin', '1234'],
  ])
  const KEPT = payloadOf([['ghi-chú', 'Đã kiểm tra ổ đĩa. '.repeat(20_000)]])

  const zipOf = (files: Record<string, string>): Upload => ({
    name: 'docs-hub-backup-2026-12-13.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])))),
  })
  const backup = (change: Record<string, unknown> = {}, payload = PAYLOAD) =>
    zipOf({
      'access.json': '{}',
      [`snapshots/${SLUG}/manifest.json`]: JSON.stringify({
        ...{
          slug: SLUG,
          id: 7,
          createdAt: '2026-12-13T01:00:00.000Z',
          deviceId: '7f3b21aa-1b2c-4d3e-8f4a-5b6c7d8e9f00',
        },
        ...{ size: Buffer.byteLength(PAYLOAD), checksum: sha256(PAYLOAD), payloadVersion: 1, files: ['payload.json'] },
        customer: 'Khách A',
        ...change,
      }),
      [`snapshots/${SLUG}/payload.json`]: payload,
    })

  const TIME = '2026-12-12T01:00:00.000Z'
  const ORIGIN = { createdAt: TIME, receivedAt: TIME, device: '7f3b21aa' }
  const COPY = { ...ORIGIN, id: 5, size: 10, checksum: 'a', chunks: 1, current: true, backedUp: true }
  const OLDER = { ...COPY, id: 4, checksum: 'b', current: false }

  interface Hub {
    sync: boolean
    missingExclusions?: string[]
    snapshots: Record<string, unknown>[]
    rules: { excluded: string[]; reset: number; customer: string | null }
    /** Pieces received, per upload. */
    uploads: Record<string, string[]>
    /** The next answers to pieces; `offline` gives none. */
    refusals: ({ status: number; code: string } | 'offline' | null)[]
    hold?: Promise<void>
  }

  async function openPage(page: Page, options: Partial<Hub> = {}): Promise<Hub> {
    const rules = { excluded: ['localStorage:mã-*'], reset: 0, customer: 'Khách A' }
    const hub: Hub = { sync: true, snapshots: [], rules, uploads: {}, refusals: [], ...options }
    const failure = (status: number, code: string) => ({ status, json: { error: { code } } })
    const list = () => ({ sync: hub.sync, missingExclusions: hub.missingExclusions, snapshots: hub.snapshots })
    await page.route('**/api/**', (route) => route.fulfill(failure(404, 'not_found')))
    await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
    await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [ENTRY] } }))
    await page.route(`**/api/pages/${SLUG}/snapshots`, (route) => route.fulfill({ json: list() }))
    await page.route(`**/api/pages/${SLUG}/snapshots/import`, async (route) => {
      const request = route.request()
      if (request.method() === 'GET') return route.fulfill({ json: hub.rules })
      await hub.hold
      const refusal = hub.refusals.shift()
      if (refusal === 'offline') return route.abort('internetdisconnected')
      if (refusal) return route.fulfill(failure(refusal.status, refusal.code))
      const meta = JSON.parse(request.headers()['x-docs-hub-sync-meta'] ?? '')
      hub.uploads[meta.upload] ??= []
      const pieces = hub.uploads[meta.upload] ?? []
      pieces[meta.idx] = request.postDataBuffer()?.toString() ?? ''
      if (meta.idx + 1 < meta.count) return route.fulfill({ status: 202, json: { received: meta.idx } })
      const time = '2026-12-13T03:00:00.000Z'
      const stored = { id: 20, createdAt: time, receivedAt: time, size: meta.size, checksum: meta.checksum }
      const others = hub.snapshots.map((snapshot) => ({ ...snapshot, current: false }))
      hub.snapshots = [{ ...stored, chunks: meta.count, device: '00000000', current: true, backedUp: false }, ...others]
      return route.fulfill({ json: { received: meta.idx } })
    })
    await page.goto(`/pages/${SLUG}`)
    await expect(section(page)).toBeVisible()
    return hub
  }

  test('brings a copy back after saying what is in it and what it does', async ({ page }) => {
    const hub = await openPage(page)
    await pick(page, backup())
    await expect(found(page)).toHaveCount(1)
    await expect(found(page)).toContainText('Dữ liệu lúc 13/12/2026 08:00')
    await expect(found(page)).toContainText('Thiết bị 7f3b21aa')
    expect((await importButton(page).boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await page.setViewportSize({ width: 360, height: 780 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)

    await importButton(page).click()
    await expect(dialog(page)).toContainText('mã-pin (khoá localStorage)')
    await expect(dialog(page)).toContainText('Mọi thiết bị của bạn nhận bản này ở lần mở trang tiếp theo')
    await expect(dialog(page)).toContainText('Hub chưa có bản nào của trang. Nếu một thiết bị còn dữ liệu,')
    await expect(dialog(page)).not.toContainText('60 MB')
    await expect(dialog(page).getByRole('checkbox')).toHaveCount(0)
    expect(hub.uploads).toEqual({})
    await confirm(page).click()

    const result = section(page).getByRole('status').filter({ hasText: 'Đã nạp bản “Dữ liệu lúc 13/12/2026 08:00”' })
    await expect(result).toBeFocused()
    await expect(saved(page)).toHaveCount(1)
    await expect(saved(page)).toContainText('Nạp từ bản sao lưu')
    await expect(saved(page)).toContainText('Đang dùng')
    await expect(found(page)).toHaveCount(0)
    const [pieces = [], ...others] = Object.values(hub.uploads)
    expect(others).toEqual([])
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.join('') === KEPT).toBe(true)
  })

  test('refuses a file that has nothing for this page, in words', async ({ page }) => {
    const hub = await openPage(page)
    const text = (content: string): Upload => ({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from(content) })
    const cases: [Upload, string][] = [
      [text('không phải bản sao lưu'), 'Không thấy bản sao lưu nào của docs-hub'],
      [backup({ slug: 'trang-khac' }), 'chỉ có của trang khác'],
      [backup({}, PAYLOAD.replace('1234', '1235')), 'không khớp mã kiểm tra'],
      [backup({ size: 20_000_001 }), 'lớn hơn 20 MB'],
    ]
    for (const [file, message] of cases) {
      await pick(page, file)
      await expect(alert(section(page))).toContainText(message)
      await expect(found(page)).toHaveCount(0)
    }
    hub.rules.excluded = ['localStorage:*']
    await pick(page, backup())
    await expect(alert(section(page))).toContainText('không có gì để nạp')
    expect(hub.uploads).toEqual({})
  })

  test('asks for a tick when the data may be of a former customer', async ({ page }) => {
    const hub = await openPage(page)
    await pick(page, backup({ customer: 'Khách B' }))
    await importButton(page).click()
    await expect(dialog(page)).toContainText('ghi trang này là của “Khách B”, còn bây giờ trang là của “Khách A”.')
    await expect(dialog(page)).toContainText('hiện trong trang trên mọi thiết bị của bạn')
    await expect(dialog(page)).toContainText('lần nạp sau sẽ không hỏi lại')
    await confirm(page).click()
    const tick = dialog(page).getByRole('checkbox')
    await expect(tick).toBeFocused()
    await expect(dialog(page)).toContainText('Đánh dấu ô này thì mới tiếp tục được.')
    expect(hub.uploads).toEqual({})
    await tick.check()
    await confirm(page).click()
    await expect(saved(page)).toHaveCount(1)

    // An old backup does not say whose it was, and this one is from before the page was given away.
    await pick(page, backup({ customer: undefined }, PAYLOAD))
    await expect(found(page)).toContainText('Trang đang dùng đúng dữ liệu này, không cần nạp.')
    hub.rules.reset = 7
    hub.rules.excluded = []
    await pick(page, backup())
    await importButton(page).click()
    await expect(dialog(page)).toContainText('trước lần trang bị gỡ hoặc được giao cho khách hàng khác')
  })

  test('goes on where a lost connection stopped it, and keeps the data until then', async ({ page }) => {
    const hub = await openPage(page, { refusals: [null, 'offline'] })
    await pick(page, backup())
    await importButton(page).click()
    await confirm(page).click()
    await expect(alert(dialog(page))).toContainText('Không có kết nối mạng')
    expect(hub.snapshots).toEqual([])
    await confirm(page).click()
    await expect(saved(page)).toHaveCount(1)
    expect(Object.values(hub.uploads).map((pieces) => pieces.join('') === KEPT)).toEqual([true])
  })

  test('says that the oldest copies make room, and that they may be gone when it fails', async ({ page }) => {
    const full = { ...OLDER, size: 59_900_000 }
    const hub = await openPage(page, { snapshots: [COPY, full], refusals: [null, { status: 500, code: 'internal' }] })
    await pick(page, backup())
    await importButton(page).click()
    await expect(dialog(page)).toContainText('vượt 60 MB, nên các bản cũ nhất bị xoá ngay khi bắt đầu nạp')
    await expect(dialog(page)).toContainText('Bản đang dùng hiện nay vẫn nằm trong danh sách')
    await expect(dialog(page)).not.toContainText('Hub chưa có bản nào')
    // The hub deletes it with the first piece.
    hub.snapshots = [COPY]
    await confirm(page).click()
    await expect(alert(dialog(page))).toContainText('Các thiết bị vẫn dùng dữ liệu như trước.')
    await expect(alert(dialog(page))).toContainText('Các bản cũ nhất của trang có thể đã bị xoá để nhường chỗ.')
    await expect(saved(page)).toHaveCount(1)
  })

  test('shows the progress and a failure in the section when the dialog was closed', async ({ page }) => {
    let release = () => {}
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    await openPage(page, { hold, refusals: [{ status: 409, code: 'page_reset' }], snapshots: [COPY, OLDER] })
    await pick(page, backup())
    await importButton(page).click()
    await confirm(page).click()
    await dialog(page).getByRole('button', { name: 'Đóng' }).click()
    await expect(found(page).getByRole('button', { name: 'Đang nạp… 0%' })).toBeFocused()
    // Going back to another copy meanwhile would be undone by the last piece.
    await expect(
      saved(page)
        .nth(1)
        .getByRole('button', { name: /^Dùng lại bản này/ }),
    ).toBeDisabled()
    release()
    await expect(alert(section(page))).toContainText('Hãy chọn lại file sao lưu')
    // What was read no longer fits the page.
    await expect(found(page)).toHaveCount(0)
  })

  test('offers no import while sync is off', async ({ page }) => {
    await openPage(page, { sync: false, snapshots: [COPY] })
    await expect(section(page)).toContainText('Muốn nạp dữ liệu từ bản sao lưu thì bật đồng bộ trước.')
    await expect(section(page).getByText('Nạp từ bản sao lưu', { exact: true })).toHaveCount(0)
  })
})

test.describe('with the real hub and gate', () => {
  test.use({ baseURL: FULLSTACK_ORIGIN, navigationTimeout: 30_000 })
  test.setTimeout(150_000)

  const DEPLOY_TIMEOUT = 45_000
  const SETTINGS_KEY = 'sample:settings'
  const NOTE = 'Ca sáng: đã thay bóng đèn kho số 2.'
  const fixture = (name: string) => readFile(new URL(`./fixtures/sync-app/${name}`, import.meta.url))

  /** The demo serves the files of a page as they are published: the script and its tag, which a deploy adds, are ours. */
  const prepare = (context: BrowserContext) =>
    context.route('**/__hub/sync.js', async (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: await readFile(new URL('../apps/gate/dist/client/sync.js', import.meta.url), 'utf8'),
      }),
    )

  async function signIn(page: Page): Promise<void> {
    // Sign-ins are limited per address.
    const address = `198.18.${randomInt(256)}.${randomInt(256)}`
    await page.context().setExtraHTTPHeaders({ 'CF-Connecting-IP': address })
    const press = async () => {
      await page.goto('/')
      await page.getByRole('button', { name: 'Đăng nhập bằng GitHub' }).click()
      await page.waitForURL((url) => url.pathname === '/' || url.searchParams.has('error'))
    }
    await press()
    // Of two tests that sign in first at the same moment only one can make the owner's account.
    if (new URL(page.url()).searchParams.has('error')) await press()
    await expect(page.getByRole('heading', { name: 'Danh mục', exact: true })).toBeVisible()
  }

  /** Publishes the sample app as the next version of the page and waits until it runs. */
  async function publishApp(page: Page, slug: string, syncExclude?: { localStorage: string[] }): Promise<void> {
    const hub: HubFetch = async (path, { method, headers, body } = {}) => {
      const init = { method, headers: { ...headers, Origin: FULLSTACK_ORIGIN }, data: body }
      const response = await page.request.fetch(FULLSTACK_ORIGIN + path, init)
      const get = (name: string) => response.headers()[name.toLowerCase()] ?? null
      return { ok: response.ok(), status: response.status(), headers: { get }, json: () => response.json() }
    }
    const tag = `<script src="/__hub/sync.js"${syncExcludeAttribute(syncExclude)}>`
    const html = (await fixture('index.html')).toString().replace('<script src="/__hub/sync.js">', tag)
    const files = { 'index.html': Buffer.from(html), 'app.js': await fixture('app.js') }
    const versionsOf = async () => {
      const answer = await page.request.get(`/api/pages/${slug}/versions`)
      return answer.ok() ? ((await answer.json()) as { versions: { deployStatus: string }[] }).versions : []
    }
    const before = (await versionsOf()).length
    const meta = before > 0 ? await (await page.request.get(`/api/pages/${slug}/meta`)).json() : null
    await publishPage({
      hub,
      slug,
      meta: {
        ...{ title: 'Ghi chú mẫu', type: 'app', project: 'Dự án thử', status: 'active', tags: [] },
        ...{ entry: 'index.html', spa: false, sync: true, ...(syncExclude && { syncExclude }) },
      },
      files: Object.entries(files).map(([path, bytes]) => ({
        path,
        size: bytes.byteLength,
        read: async () => new Uint8Array(bytes),
      })),
      base: meta && { commit: meta.commit, tree: meta.tree },
      deleteCopiesFor: syncExclude?.localStorage.map((name) => `localStorage:${name}`),
    })
    await expect
      .poll(async () => (await versionsOf()).map(({ deployStatus }) => deployStatus), { timeout: DEPLOY_TIMEOUT })
      .toEqual(['live', ...Array(before).fill(expect.any(String))])
  }

  async function newDevice(browser: Browser): Promise<Page> {
    const context = await browser.newContext()
    await prepare(context)
    const page = await context.newPage()
    await signIn(page)
    await recordSyncEvents(page)
    return page
  }

  test('a device gets back what only the downloaded backup still had', async ({ page, browser }, testInfo) => {
    const slug = `nap-lai-${randomInt(36 ** 5).toString(36)}`
    await signIn(page)
    await publishApp(page, slug)

    const first = await newDevice(browser)
    await first.goto(pageOrigin(slug))
    await waitForSyncEvent(first, { reason: 'start' })
    await saveNote(first, NOTE)
    await pushNow(first)
    await first.context().close()

    await page.goto('/settings')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Tải bản sao lưu' }).click()
    const file = testInfo.outputPath('sao-luu.zip')
    await (await download).saveAs(file)

    // The hub loses every copy: the page now keeps its settings on the device.
    await publishApp(page, slug, { localStorage: [SETTINGS_KEY] })
    await page.goto(`/pages/${slug}`)
    await expect(section(page)).toContainText('Chưa có bản nào.')

    await pick(page, file)
    await importButton(page).click()
    await expect(dialog(page)).toContainText(SETTINGS_KEY)
    await confirm(page).click()
    await expect(section(page).getByRole('status').filter({ hasText: 'từ bản sao lưu' })).toBeFocused()
    const list = await (await page.request.get(`/api/pages/${slug}/snapshots`)).json()
    const [{ id }] = list.snapshots
    const stored = await (await page.request.get(`/api/backup/snapshots/${id}/chunks/0`)).text()
    expect(stored).toContain(NOTE)
    expect(stored).not.toContain(SETTINGS_KEY)

    const second = await newDevice(browser)
    await second.goto(pageOrigin(slug))
    await expect(note(second)).toHaveValue(NOTE, { timeout: 20_000 })
    // The device takes it as it is: nothing is sent back over it when it starts with the data.
    await waitForSyncEvent(second, { reason: 'start' })
    const after = await (await page.request.get(`/api/pages/${slug}/snapshots`)).json()
    expect(after.snapshots.map((snapshot: { id: number }) => snapshot.id)).toEqual([id])
    await second.context().close()
  })
})
