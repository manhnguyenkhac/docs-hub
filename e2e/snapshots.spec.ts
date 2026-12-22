import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, type Locator, type Page, type Request, test } from '@playwright/test'

// The saved app data of a page on its screen (T5.3). The hub API is a small in-memory double with invented data; the
// Worker's side is covered by apps/hub/worker/routes/snapshots.test.ts.

const ENTRY = {
  slug: 'so-tay',
  title: 'Sổ tay vận hành',
  type: 'app',
  project: 'Dự án A',
  customer: null,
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
const LIST = `/api/pages/${ENTRY.slug}/snapshots`
const PAYLOAD = JSON.stringify({ v: 1, localStorage: [['ghi-chú', 'Đã kiểm tra ổ đĩa. '.repeat(30)]], indexedDB: [] })

interface Copy {
  id: number
  createdAt: string
  receivedAt: string
  device: string
  backedUp?: boolean
}
/** First the one in use. */
const COPIES: Copy[] = [
  {
    id: 5,
    createdAt: '2026-12-13T01:00:00.000Z',
    receivedAt: '2026-12-13T01:00:10.000Z',
    device: '7f3b21aa',
    backedUp: true,
  },
  { id: 6, createdAt: '2026-12-13T00:30:00.000Z', receivedAt: '2026-12-13T02:15:00.000Z', device: '0c0f0e2a' },
  { id: 1, createdAt: '1970-01-01T00:00:00.001Z', receivedAt: '2026-12-01T03:00:00.000Z', device: '0c0f0e2a' },
]

interface Hub {
  sync: boolean
  /** Names on the list of what is never uploaded that page.json has lost. */
  missingExclusions?: string[]
  copies: Copy[]
  /** Ids sent to `use`. */
  used: number[]
  /** The next answers of these requests; `offline` gives none at all. */
  list?: { status: number; code: string } | 'offline'
  use?: { status: number; code: string }
  chunk?: { status: number; code: string }
  /** Answers wait for this. */
  hold?: Promise<void>
  damage?: (body: Buffer) => Buffer
}

const failure = ({ status, code }: { status: number; code: string }) => ({ status, json: { error: { code } } })

async function openPage(page: Page, options: Partial<Hub> = {}): Promise<Hub> {
  const hub: Hub = { sync: true, copies: [...COPIES], used: [], ...options }
  const saved = () => ({
    sync: hub.sync,
    missingExclusions: hub.missingExclusions,
    snapshots: hub.copies.map((copy, index) => ({
      backedUp: false,
      ...copy,
      size: Buffer.byteLength(PAYLOAD),
      checksum: createHash('sha256').update(PAYLOAD).digest('hex'),
      chunks: 2,
      current: index === 0,
    })),
  })
  const answer = async (request: Request) => {
    await hub.hold
    if (request.method() === 'GET') return hub.list && hub.list !== 'offline' ? failure(hub.list) : { json: saved() }
    if (hub.use) return failure(hub.use)
    const id = Number(/\/snapshots\/(\d+)\/use$/.exec(request.url())?.[1])
    hub.used.push(id)
    const chosen = hub.copies.find((copy) => copy.id === id)
    if (chosen) {
      const now = { ...chosen, createdAt: '2026-12-13T03:00:00.000Z', backedUp: false }
      hub.copies = [now, ...hub.copies.filter((copy) => copy.id !== id)]
    }
    return { json: saved() }
  }
  await page.route('**/api/**', (route) => route.fulfill(failure({ status: 404, code: 'not_found' })))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [ENTRY] } }))
  await page.route(`**${LIST}{,/*/use}`, async (route) => {
    if (hub.list === 'offline' && route.request().method() === 'GET') return route.abort('internetdisconnected')
    return route.fulfill(await answer(route.request()))
  })
  await page.route(/\/api\/backup\/snapshots\/\d+\/chunks\/\d+$/, async (route) => {
    await hub.hold
    if (hub.chunk) return route.fulfill(failure(hub.chunk))
    const half = PAYLOAD.length / 2
    const piece = Buffer.from(route.request().url().endsWith('/0') ? PAYLOAD.slice(0, half) : PAYLOAD.slice(half))
    return route.fulfill({ body: hub.damage?.(piece) ?? piece, contentType: 'application/octet-stream' })
  })
  await page.goto(`/pages/${ENTRY.slug}`)
  await expect(page.getByRole('heading', { level: 1, name: ENTRY.title })).toBeVisible()
  return hub
}

/** A promise and the function that settles it. */
function gate(): { hold: Promise<void>; release: () => void } {
  let release = () => {}
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  return { hold, release }
}

const section = (page: Page) => page.getByRole('region', { name: 'Dữ liệu đã lưu' })
const copies = (page: Page) => section(page).getByRole('list', { name: 'Các bản dữ liệu' }).getByRole('listitem')
const reuseButton = (copy: Locator) => copy.getByRole('button', { name: /^Dùng lại bản này/ })
const downloadButton = (copy: Locator) => copy.getByRole('button', { name: /^Tải về/ })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Dùng lại bản này?' })
const alert = (within: Locator) => within.getByRole('alert').filter({ hasText: /./ })

test('lists the copies, the one in use first', async ({ page }) => {
  await openPage(page)
  await expect(copies(page)).toHaveCount(3)
  await expect(copies(page).nth(0)).toContainText('Sửa lần cuối 13/12/2026 08:00')
  await expect(copies(page).nth(0)).toContainText('Nhận lúc 13/12/2026 08:00 · Thiết bị 7f3b21aa · 865 B')
  await expect(copies(page).nth(0)).toContainText('Đang dùngĐã sao lưu')
  await expect(reuseButton(copies(page).nth(0))).toHaveCount(0)
  await expect(copies(page).nth(1)).toContainText('Sửa lần cuối 13/12/2026 07:30')
  await expect(copies(page).nth(1)).not.toContainText('Đang dùng')
  // Data the page made itself has no date.
  await expect(copies(page).nth(2)).toContainText('Chưa ai sửaNhận lúc 01/12/2026 10:00')
  await expect(section(page)).not.toContainText('1970')

  const controls = [downloadButton(copies(page).nth(0)), reuseButton(copies(page).nth(1))]
  for (const control of controls) expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
})

test('goes back to an older copy after saying what that does', async ({ page }) => {
  const hub = await openPage(page)
  await reuseButton(copies(page).nth(1)).click()
  await expect(dialog(page)).toContainText('Sửa lần cuối 13/12/2026 07:30')
  await expect(dialog(page)).toContainText('Mọi thiết bị của bạn nhận bản này ở lần mở trang tiếp theo')
  await expect(dialog(page)).toContainText('Bản đang dùng hiện nay vẫn nằm trong danh sách này.')
  await expect(dialog(page).getByRole('button', { name: 'Huỷ' })).toBeFocused()
  await dialog(page).getByRole('button', { name: 'Huỷ' }).click()
  await expect(dialog(page)).toBeHidden()
  expect(hub.used).toEqual([])

  await reuseButton(copies(page).nth(1)).click()
  await dialog(page).getByRole('button', { name: 'Dùng lại' }).click()
  await expect(dialog(page)).toBeHidden()
  await expect(copies(page)).toHaveCount(3)
  await expect(copies(page).nth(0)).toContainText('Dùng lại lúc 13/12/2026 10:00')
  await expect(copies(page).nth(0)).toContainText('Đang dùng')
  await expect(copies(page).nth(1)).toContainText('Sửa lần cuối 13/12/2026 08:00')
  await expect(copies(page).nth(1)).not.toContainText('Đang dùng')
  // The list has moved under the owner's finger: the result is what they read next.
  await expect(section(page).getByText(/^Đã chuyển sang bản “Sửa lần cuối 13\/12\/2026 07:30”\./)).toBeFocused()
  expect(hub.used).toEqual([6])
})

test('saves a copy to a file', async ({ page }) => {
  const { hold, release } = gate()
  const hub = await openPage(page)
  await expect(copies(page)).toHaveCount(3)
  hub.hold = hold
  const copy = copies(page).nth(1)
  const downloading = page.waitForEvent('download')
  await downloadButton(copy).click()
  await expect(copy.getByRole('button', { name: 'Đang tải… 0%' })).toBeDisabled()
  release()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('so-tay-du-lieu-2026-12-13-09h15.json')
  expect(await readFile(await download.path(), 'utf8')).toBe(PAYLOAD)
  await expect(copy.getByRole('status')).toHaveText(/^Đã tải xong\./)
  // For a browser that does not save by itself.
  const again = page.waitForEvent('download')
  await copy.getByRole('link', { name: 'Lưu file' }).click()
  expect((await again).suggestedFilename()).toBe(download.suggestedFilename())
})

test('gives no file when the data is damaged or gone', async ({ page }) => {
  let downloads = 0
  page.on('download', () => {
    downloads += 1
  })
  const hub = await openPage(page, {
    // The same length, another content.
    damage: (body) => Buffer.from(body.toString('latin1').replace('1', '2'), 'latin1'),
  })
  const copy = copies(page).nth(1)
  await downloadButton(copy).click()
  await expect(alert(copy)).toHaveText('Dữ liệu tải về không khớp mã kiểm tra nên không tạo file. Vui lòng thử lại.')
  await expect(copy.getByRole('link')).toHaveCount(0)

  hub.chunk = { status: 404, code: 'snapshot_not_found' }
  await downloadButton(copy).click()
  await expect(alert(copy)).toHaveText('Không tải được bản này. Bản này vừa được dọn đi để nhường chỗ cho bản mới hơn.')
  hub.copies = COPIES.filter(({ id }) => id !== 6)
  await copy.getByRole('button', { name: 'Cập nhật danh sách' }).click()
  await expect(copies(page)).toHaveCount(2)
  expect(downloads).toBe(0)
})

test('explains why a copy could not be used, also when the dialog was closed meanwhile', async ({ page }) => {
  const hub = await openPage(page, { use: { status: 404, code: 'snapshot_not_found' } })
  await reuseButton(copies(page).nth(1)).click()
  hub.copies = COPIES.filter(({ id }) => id !== 6)
  await dialog(page).getByRole('button', { name: 'Dùng lại' }).click()
  await expect(alert(dialog(page))).toHaveText(
    'Không dùng lại được bản này. Bản này vừa được dọn đi để nhường chỗ cho bản mới hơn.',
  )
  await dialog(page).getByRole('button', { name: 'Huỷ' }).click()
  await expect(copies(page)).toHaveCount(2)
  await expect(alert(section(page))).toHaveCount(0)

  const { hold, release } = gate()
  Object.assign(hub, { use: { status: 500, code: 'internal_error' }, hold })
  await reuseButton(copies(page).nth(1)).click()
  await dialog(page).getByRole('button', { name: 'Dùng lại' }).click()
  await expect(dialog(page).getByRole('button', { name: 'Đang chuyển…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  // The row keeps saying what runs.
  const running = copies(page)
    .nth(1)
    .getByRole('button', { name: /^Đang chuyển sang bản này/ })
  await expect(running).toBeDisabled()
  await expect(running).toHaveText('Đang chuyển…')
  release()
  // The hub failed while making the change: the list read again tells that the copy is not in use.
  const failed = alert(section(page))
  await expect(failed).toHaveText(
    'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ bản này đã được dùng chưa. Lúc kiểm tra lại, hub chưa có thay đổi này nên bạn có thể thử lại.',
  )
  await expect(page.locator(':focus')).toContainText('không rõ bản này')
  await expect(reuseButton(copies(page).nth(1))).toBeEnabled()
})

test('is not there for a page without data', async ({ page }) => {
  const answered = page.waitForResponse(`**${LIST}`)
  await openPage(page, { sync: false, copies: [] })
  await answered
  await expect(page.getByRole('region', { name: 'Thông tin mô tả' })).toBeVisible()
  await expect(section(page)).toHaveCount(0)
})

test('keeps the copies of a page whose sync is off, and says that devices get none', async ({ page }) => {
  await openPage(page, { sync: false })
  await expect(section(page)).toContainText('Trang đang tắt đồng bộ')
  await reuseButton(copies(page).nth(1)).click()
  await expect(dialog(page)).toContainText('chỉ nhận bản này sau khi trang đồng bộ lại')
  await expect(dialog(page)).not.toContainText('lần mở trang tiếp theo')
})

test('says why the sync is paused when page.json has lost names, and what to do', async ({ page }) => {
  const missingExclusions = ['localStorage:pin']
  await openPage(page, { missingExclusions })
  await expect(section(page)).toContainText('Đồng bộ của trang đang tạm dừng')
  await expect(section(page).getByRole('listitem').filter({ hasText: 'pin (khoá localStorage)' })).toBeVisible()
  await expect(section(page)).toContainText('bấm “Sửa thông tin” rồi “Lưu thông tin”')
  await expect(section(page)).not.toContainText('bản sửa sau được dùng')
  await expect(copies(page)).toHaveCount(3)
  await reuseButton(copies(page).nth(1)).click()
  await expect(dialog(page)).toContainText('chỉ nhận bản này sau khi trang đồng bộ lại')
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth] as const)
  expect(width[0]).toBeLessThanOrEqual(width[1])

  await openPage(page, { missingExclusions, copies: [] })
  await expect(section(page)).toContainText('Đồng bộ của trang đang tạm dừng')
  await expect(section(page)).toContainText('Chưa có bản nào.')
  await expect(section(page)).not.toContainText('Bản đầu tiên được gửi lên')
})

test('shows that it is loading, that there is no copy yet, and what went wrong', async ({ page }) => {
  const { hold, release } = gate()
  const hub = await openPage(page, { copies: [], hold })
  await expect(section(page).getByText('Đang tải danh sách dữ liệu đã lưu…')).toBeAttached()
  release()
  await expect(section(page).getByText('Chưa có bản nào.')).toBeVisible()

  hub.list = { status: 500, code: 'internal_error' }
  await page.reload()
  await expect(alert(section(page))).toHaveText('Không tải được danh sách dữ liệu đã lưu. Vui lòng thử lại.')
  hub.list = 'offline'
  await section(page).getByRole('button', { name: 'Thử lại' }).click()
  await expect(alert(section(page))).toHaveText('Không có kết nối mạng. Kiểm tra mạng rồi thử lại.')
  hub.list = undefined
  hub.copies = [...COPIES]
  await section(page).getByRole('button', { name: 'Thử lại' }).click()
  await expect(copies(page)).toHaveCount(3)
  await expect(alert(section(page))).toHaveCount(0)
})

test('counts a copy as in use when the answer was lost but the list read again says so', async ({ page }) => {
  const hub = await openPage(page)
  // Made, but its answer is lost on the way.
  await page.route(`**${LIST}/*/use`, (route) => {
    const id = Number(/\/snapshots\/(\d+)\/use$/.exec(route.request().url())?.[1])
    const chosen = hub.copies.find((copy) => copy.id === id)
    if (chosen) hub.copies = [chosen, ...hub.copies.filter((copy) => copy.id !== id)]
    return route.abort('connectionreset')
  })
  await reuseButton(copies(page).nth(1)).click()
  await dialog(page).getByRole('button', { name: 'Dùng lại' }).click()
  await expect(copies(page).nth(0)).toContainText('Đang dùng')
  await expect(alert(section(page))).toHaveCount(0)
})
