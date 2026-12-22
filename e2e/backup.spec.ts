import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'

// The backup section of the settings screen (T5.4). The hub API is mocked with the contract of
// packages/shared/src/backup.ts and invented data; the Worker's side is covered by apps/hub/worker/backup and
// apps/hub/worker/routes/backup.test.ts.

test.use({ timezoneId: 'Asia/Ho_Chi_Minh' })

const CHUNK_CHARS = 200_000
const NOTES = { v: 1, localStorage: [['ghi-chú', 'Đã kiểm tra ổ đĩa ở phòng máy. '.repeat(20_000)]], indexedDB: [] }
const LARGE = JSON.stringify(NOTES)
const SMALL = '{"v":1,"localStorage":[["thứ tự","tăng dần"]],"indexedDB":[]}'
const ACCESS = {
  pages: [
    {
      slug: 'so-tay',
      visibility: 'link',
      hasPassword: false,
      links: [{ label: 'Anh An', expiresAt: '2027-01-01T00:00:00.000Z' }],
    },
  ],
}
const CATALOG = { pages: [{ slug: 'so-tay', title: 'Sổ tay vận hành', searchText: 'so tay van hanh' }] }

/** Pieces of a payload, characters whole, as the Worker hands them out. */
const piecesOf = (payload: string) => payload.match(new RegExp(`[^]{1,${CHUNK_CHARS}}`, 'gu')) ?? []

interface Saved {
  slug: string
  title: string
  id: number
  payload: string
  /** Default: a date; null when nobody has edited the data. */
  createdAt?: null
  backedUpAt?: string
  lastBackupAt?: string
}
const PAGES: Saved[] = [
  { slug: 'cham-cong', title: 'Chấm công', id: 4, payload: SMALL, backedUpAt: '2026-12-12T18:30:00.000Z' },
  { slug: 'so-tay', title: 'Sổ tay vận hành', id: 9, payload: LARGE, lastBackupAt: '2026-12-11T02:05:00.000Z' },
  { slug: 'kho', title: 'Kiểm kê kho', id: 11, payload: SMALL, createdAt: null },
]

interface Hub {
  pages: Saved[]
  /** Ids of the snapshots whose chunks arrive changed. */
  damaged?: number[]
  failList?: boolean
  failChunks?: { status: number; code: string }
  /** Chunk answers wait for this. */
  hold?: Promise<void>
}

const error = (status: number, code: string) => ({ status, json: { error: { code, message: code } } })

async function openSettings(page: Page, options: Partial<Hub> = {}): Promise<Hub> {
  const hub: Hub = { pages: PAGES, ...options }
  await page.route('**/api/**', (route) => route.fulfill(error(404, 'not_found')))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/tokens', (route) => route.fulfill({ json: { tokens: [] } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: CATALOG }))
  await page.route('**/api/backup', (route) => {
    if (hub.failList) return route.fulfill(error(500, 'internal_error'))
    const pages = hub.pages.map(({ slug, title, id, payload, createdAt, backedUpAt = null, lastBackupAt }) => ({
      slug,
      title,
      lastBackupAt: lastBackupAt ?? backedUpAt,
      snapshot: {
        id,
        createdAt: createdAt === undefined ? '2026-12-13T01:00:00.000Z' : createdAt,
        size: Buffer.byteLength(payload),
        checksum: createHash('sha256').update(payload).digest('hex'),
        deviceId: '0c0f0e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00',
        chunks: piecesOf(payload).length,
        backedUpAt,
      },
    }))
    return route.fulfill({ json: { pages, access: ACCESS } })
  })
  await page.route(/\/api\/backup\/snapshots\/\d+\/chunks\/\d+$/, async (route) => {
    await hub.hold
    const [, id, idx] = /snapshots\/(\d+)\/chunks\/(\d+)$/.exec(route.request().url()) ?? []
    const piece = piecesOf(hub.pages.find((saved) => saved.id === Number(id))?.payload ?? '')[Number(idx)] ?? ''
    if (hub.failChunks) return route.fulfill(error(hub.failChunks.status, hub.failChunks.code))
    // The same length, another content.
    const body = Buffer.from(hub.damaged?.includes(Number(id)) ? piece.replace('1', '2') : piece)
    return route.fulfill({ body, contentType: 'application/octet-stream' })
  })
  await page.goto('/settings')
  return hub
}

const section = (page: Page) => page.getByRole('region', { name: 'Sao lưu' })
const start = (page: Page) => section(page).getByRole('button', { name: 'Tải bản sao lưu' })
const saveLink = (page: Page) => section(page).getByRole('link', { name: 'Lưu file ZIP' })
const alert = (page: Page) => section(page).getByRole('alert').filter({ hasText: /./ })

test('shows the last backup of each page', async ({ page }) => {
  await openSettings(page)
  const items = section(page).getByRole('list', { name: 'Dữ liệu ứng dụng theo trang' }).getByRole('listitem')
  await expect(items).toHaveText([
    'Chấm côngSao lưu lần cuối 13/12/2026 01:30',
    /^Sổ tay vận hànhSao lưu lần cuối 11\/12\/2026 09:05 · dữ liệu lúc 13\/12\/2026 08:00 \(.+ KB\) đang chờ sao lưu$/,
    /^Kiểm kê khoChưa sao lưu lần nào · dữ liệu chưa ai sửa \(\d+ B\) đang chờ sao lưu$/,
  ])
  expect((await start(page).boundingBox())?.height).toBeGreaterThanOrEqual(44)
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
})

test('saves a zip with the data of every page, after a warning that it is not encrypted', async ({ page }) => {
  let release = () => {}
  await openSettings(page, { hold: new Promise((resolve) => (release = resolve)) })
  await expect(start(page)).toHaveAccessibleDescription(/không được mã hoá: ai mở được file đều đọc được/)

  const downloading = page.waitForEvent('download')
  await start(page).click()
  await expect(section(page).getByRole('progressbar', { name: 'Tiến độ tải dữ liệu' })).toBeVisible()
  await expect(section(page).getByText(/^0\/3 trang · 0 B/)).toBeVisible()
  await expect(section(page).getByRole('button', { name: 'Đang tạo…' })).toBeDisabled()
  release()

  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^docs-hub-backup-\d{4}-\d{2}-\d{2}\.zip$/)
  const files = unzipSync(new Uint8Array(await readFile(await download.path())))
  const text = (path: string) => strFromU8(files[path] ?? new Uint8Array())
  expect(Object.keys(files).sort()).toEqual([
    'access.json',
    'catalog.json',
    ...['cham-cong', 'kho', 'so-tay'].flatMap((slug) => [
      `snapshots/${slug}/manifest.json`,
      `snapshots/${slug}/payload.json`,
    ]),
  ])
  expect(JSON.parse(text('snapshots/so-tay/payload.json'))).toEqual(NOTES)
  expect(text('snapshots/kho/payload.json')).toBe(SMALL)
  expect(JSON.parse(text('snapshots/so-tay/manifest.json'))).toMatchObject({
    id: 9,
    checksum: createHash('sha256')
      .update(files['snapshots/so-tay/payload.json'] ?? '')
      .digest('hex'),
    payloadVersion: 1,
    files: ['payload.json'],
  })
  expect(JSON.parse(text('snapshots/kho/manifest.json')).createdAt).toBe('chưa ai sửa')
  expect(JSON.parse(text('access.json'))).toEqual(ACCESS)
  expect(JSON.parse(text('catalog.json'))).toEqual(CATALOG.pages)

  await expect(section(page).getByRole('status')).toContainText(`Đã tạo ${download.suggestedFilename()}`)
  await expect(section(page).getByRole('progressbar')).toHaveCount(0)
  await expect(alert(page)).toHaveCount(0)
  // For a browser that does not save by itself.
  const again = page.waitForEvent('download')
  await saveLink(page).click()
  expect((await again).suggestedFilename()).toBe(download.suggestedFilename())
})

test('leaves out a page whose data does not match its checksum, and names it on screen and in the zip', async ({
  page,
}) => {
  const hub = await openSettings(page, { damaged: [9] })
  let downloading = page.waitForEvent('download')
  await start(page).click()

  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^docs-hub-backup-\d{4}-\d{2}-\d{2}-chua-day-du\.zip$/)
  const files = unzipSync(new Uint8Array(await readFile(await download.path())))
  expect(Object.keys(files).sort()).toEqual([
    'CHUA-DAY-DU.txt',
    'access.json',
    'catalog.json',
    ...['cham-cong', 'kho'].flatMap((slug) => [`snapshots/${slug}/manifest.json`, `snapshots/${slug}/payload.json`]),
  ])
  expect(strFromU8(files['CHUA-DAY-DU.txt'] ?? new Uint8Array())).toContain(
    '- Sổ tay vận hành (so-tay): Dữ liệu tải về không khớp mã kiểm tra.',
  )
  await expect(alert(page)).toContainText('Bản sao lưu chưa đầy đủ: thiếu dữ liệu ứng dụng của 1/3 trang.')
  await expect(alert(page).getByRole('listitem')).toHaveText([
    'Sổ tay vận hành: Dữ liệu tải về không khớp mã kiểm tra.',
  ])
  await expect(section(page).getByRole('status')).toContainText('Đã tạo bản chưa đầy đủ docs-hub-backup-')
  await expect(saveLink(page)).toBeVisible()
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)

  hub.damaged = []
  downloading = page.waitForEvent('download')
  await start(page).click()
  expect((await downloading).suggestedFilename()).not.toContain('chua-day-du')
  await expect(alert(page)).toHaveCount(0)
})

test('offers no file when the data of every page is missing', async ({ page }) => {
  let downloads = 0
  page.on('download', () => {
    downloads += 1
  })
  await openSettings(page, { damaged: [4, 9, 11] })
  await start(page).click()
  await expect(alert(page)).toContainText('Không tạo file: không tải được dữ liệu ứng dụng của trang nào.')
  await expect(alert(page).getByRole('listitem')).toHaveCount(3)
  await expect(saveLink(page)).toHaveCount(0)
  expect(downloads).toBe(0)
})

test('explains a snapshot that is gone, a lost session and a failed list', async ({ page }) => {
  const hub = await openSettings(page, { failList: true })
  await expect(alert(page)).toHaveText('Không tải được danh sách bản sao lưu. Vui lòng thử lại.')
  hub.failList = false
  await section(page).getByRole('button', { name: 'Thử lại' }).click()
  await expect(section(page).getByRole('listitem')).toHaveCount(3)

  hub.failChunks = { status: 404, code: 'snapshot_not_found' }
  await start(page).click()
  await expect(alert(page).getByRole('listitem').first()).toHaveText('Chấm công: Vừa được thay bằng bản mới hơn.')
  hub.failChunks = { status: 401, code: 'unauthorized' }
  await start(page).click()
  await expect(alert(page).getByRole('listitem').first()).toHaveText(
    'Chấm công: Phiên đăng nhập đã hết hạn. Mở lại docs-hub để đăng nhập lại.',
  )
  await expect(saveLink(page)).toHaveCount(0)
})

test('without app data still saves the catalog and the access settings', async ({ page }) => {
  await openSettings(page, { pages: [] })
  await expect(section(page).getByText(/^Chưa có trang nào gửi dữ liệu ứng dụng\./)).toBeVisible()
  const downloading = page.waitForEvent('download')
  await start(page).click()
  const files = unzipSync(new Uint8Array(await readFile(await (await downloading).path())))
  expect(Object.keys(files)).toEqual(['access.json', 'catalog.json'])
})
