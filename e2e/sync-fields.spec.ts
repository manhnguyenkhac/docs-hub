import { createHash } from 'node:crypto'
import { expect, type Locator, type Page, type Route, test } from '@playwright/test'

// Turning data sync on and off in the hub, and the names of the data that stays on the device (#65, D-74). The hub API
// is mocked (invented data); what the hub does with the list has its own tests (worker/content/exclusions.test.ts).

const BASE = { commit: 'a'.repeat(40), tree: 'b'.repeat(40) }
const SAVED = 'c'.repeat(40)
const ENTRY = {
  slug: 'so-thu-chi',
  title: 'Sổ thu chi',
  type: 'app',
  project: 'Dự án A',
  customer: null,
  status: 'active',
  summary: null,
  tags: [],
  appliesTo: null,
  verifiedAt: null,
  searchText: 'so thu chi',
  visibility: 'private',
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
}
const OFF = {
  title: 'Sổ thu chi',
  type: 'app',
  project: 'Dự án A',
  status: 'active',
  tags: [],
  entry: 'index.html',
  spa: false,
  sync: false,
}
const ON = { ...OFF, sync: true, syncExclude: { localStorage: ['pin'] } }
type Meta = typeof OFF & { syncExclude?: { localStorage?: string[]; indexedDB?: string[] } }

const namesOf = ({ syncExclude: { localStorage = [], indexedDB = [] } = {} }: Meta) => [
  ...indexedDB.map((name) => `indexedDB:${name}`),
  ...localStorage.map((name) => `localStorage:${name}`),
]

/** The page `so-thu-chi`. `onWrite` may answer a save or a publish itself and return true. */
async function mockApi(
  page: Page,
  meta: Meta,
  options: {
    /** What the hub adds to the page.json it reads: copies of the data, names that page.json has lost. */
    known?: { hasCopies?: true; missingExclusions?: string[] }
    files?: string[]
    onWrite?: (route: Route, count: number) => Promise<boolean>
  } = {},
) {
  const state = { meta, writes: [] as Record<string, unknown>[] }
  const write = async (route: Route) => {
    const body = route.request().postDataJSON() as { meta: Meta }
    state.writes.push(body)
    if (await options.onWrite?.(route, state.writes.length)) return
    state.meta = body.meta
    await route.fulfill({ json: { commit: SAVED } })
  }
  const paths = ['index.html', ...(options.files ?? [])]
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: { code: 'not_found' } } }))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [ENTRY] } }))
  await page.route('**/api/pages/so-thu-chi/snapshots', (route) => {
    const exclusions = [...namesOf(state.meta), ...(options.known?.missingExclusions ?? [])]
    const missing = options.known?.missingExclusions
    return route.fulfill({
      json: {
        sync: state.meta.sync,
        ...(exclusions.length > 0 && { exclusions }),
        ...(missing && { missingExclusions: missing }),
        snapshots: [],
      },
    })
  })
  await page.route('**/api/pages/*/versions?*', (route) => {
    const version = { message: 'x', createdAt: '2026-12-01T00:00:00.000Z', source: 'hub', current: true }
    const commit = state.writes.length > 0 ? SAVED : BASE.commit
    return route.fulfill({ json: { versions: [{ ...version, commit, deployStatus: 'pending' }], nextPage: null } })
  })
  await page.route('**/api/pages/so-thu-chi/versions/*/files', (route) =>
    route.fulfill({
      json: {
        sha: BASE.tree,
        truncated: false,
        tree: paths.map((path) => ({ path: `site/${path}`, type: 'blob', sha: 'e'.repeat(40), size: 10 })),
      },
    }),
  )
  await page.route('**/api/pages/so-thu-chi/meta', (route) =>
    route.request().method() === 'PUT'
      ? write(route)
      : route.fulfill({ json: { meta: state.meta, ...options.known, ...BASE } }),
  )
  await page.route('**/api/publish/blobs', (route) => {
    const bytes = Buffer.from((route.request().postDataJSON() as { content: string }).content, 'base64')
    const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    return route.fulfill({ json: { sha } })
  })
  await page.route('**/api/publish/commit', write)
  return state
}

const askForConsent = (route: Route, exclusions: string[]) =>
  route.fulfill({ status: 409, json: { error: { code: 'copies_deletion_required', message: 'x', exclusions } } })

const section = (page: Page) => page.getByRole('region', { name: 'Thông tin mô tả' })
const editSync = (page: Page) => section(page).getByRole('button', { name: 'Sửa đồng bộ' })
const syncSwitch = (page: Page) => page.getByRole('checkbox', { name: 'Đồng bộ dữ liệu trình duyệt' })
const syncTitle = (page: Page) => page.getByText(/^Đồng bộ dữ liệu giữa các thiết bị: đang (?:bật|tắt)$/)
const list = (page: Page) => page.getByRole('list', { name: 'Danh sách dữ liệu chỉ nằm trên thiết bị' })
const nameField = (page: Page) => page.getByRole('textbox', { name: /^Tên (?:khoá|cơ sở dữ liệu)$/ })
const addButton = (page: Page) => page.getByRole('button', { name: 'Thêm tên' })
const save = (page: Page) => section(page).getByRole('button', { name: 'Lưu thông tin' })
const outcome = (page: Page) => section(page).getByRole('status').last()
const consent = (page: Page) => page.getByRole('checkbox', { name: 'Xoá mọi bản dữ liệu của trang mà hub đang giữ' })
const height = async (control: Locator) => (await control.boundingBox())?.height ?? 0
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/** The editor of the page, opened at the data sync. */
async function openSync(page: Page) {
  await page.goto('/pages/so-thu-chi')
  await editSync(page).click()
  await expect(syncSwitch(page)).toBeFocused()
}

async function add(page: Page, name: string, kind = 'Khoá localStorage') {
  await page.getByLabel('Loại dữ liệu').selectOption(kind)
  await nameField(page).fill(name)
  await addButton(page).click()
}

test('publishes a new page that syncs, with the names that stay on the device', async ({ page }) => {
  const state = await mockApi(page, OFF)
  await page.goto('/publish')
  await page.getByText('Dán HTML', { exact: true }).click()
  await page.getByLabel('Mã HTML').fill('<!doctype html><title>Ghi chú</title><h1>Ghi chú</h1>')
  await page.getByLabel('Loại trang').selectOption('app')
  await page.getByLabel('Dự án', { exact: true }).fill('Dự án A')
  await syncTitle(page).click()
  await expect(syncSwitch(page)).not.toBeChecked()
  await expect(nameField(page)).toHaveCount(0)

  await syncSwitch(page).check()
  await expect(
    page.getByText('được chép lên hub và sao lưu vào repo docs-hub-backup mà chỉ bạn xem được'),
  ).toContainText('không mã hoá')
  await expect(page.getByText('Đồng bộ chỉ bắt đầu khi phiên bản này đã lên mạng và bạn mở lại trang.')).toBeVisible()
  // The hub forgets the list of a page that was deleted once another one is made at its address.
  await expect(page.getByText('Nếu địa chỉ này từng là của một trang đã xoá')).toBeVisible()
  await expect(page.getByText('Chưa có tên nào. Trang không giữ gì bí mật thì để trống.')).toBeVisible()

  // The key of the keyboard adds the name; it does not publish the page.
  await nameField(page).fill('pin')
  await nameField(page).press('Enter')
  await expect(nameField(page)).toHaveValue('')
  await expect(nameField(page)).toBeFocused()
  await add(page, 'khoa-rieng', 'Cơ sở dữ liệu IndexedDB')
  await expect(list(page).getByRole('listitem')).toHaveText([
    /^pin \(khoá localStorage\)/,
    /^khoa-rieng \(cơ sở dữ liệu IndexedDB\)/,
  ])
  await expect(page.getByText('Đã thêm "khoa-rieng" vào danh sách.')).toBeAttached()
  expect(state.writes).toEqual([])

  await page.getByRole('button', { name: 'Đăng trang' }).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng trang' })).toBeVisible()
  expect(state.writes).toHaveLength(1)
  expect(state.writes[0]).toMatchObject({
    slug: 'ghi-chu',
    baseTree: null,
    meta: { sync: true, syncExclude: { localStorage: ['pin'], indexedDB: ['khoa-rieng'] } },
  })
})

test('turns sync on for a page from its screen, and says when it starts', async ({ page }) => {
  const state = await mockApi(page, OFF, { files: ['sw.js'] })
  await page.goto('/pages/so-thu-chi')
  await expect(section(page).getByText('Đang tắt', { exact: true })).toBeVisible()
  expect(await height(editSync(page))).toBeGreaterThanOrEqual(44)
  await openSync(page)
  await expect(page.getByText('Trang có file giống service worker ("sw.js")')).toHaveCount(0)
  await syncSwitch(page).check()
  await expect(page.getByText('Trang có file giống service worker ("sw.js")')).toContainText(
    /đóng hết các tab .*“Dữ liệu đã lưu” vẫn chưa có bản nào thì trang chưa đồng bộ: .*file service worker đã đổi nội dung/,
  )
  await expect(page.getByText('Nếu địa chỉ này từng là của một trang đã xoá')).toHaveCount(0)
  await add(page, 'pin')
  // The hub keeps no copies of a page that never synced.
  await expect(consent(page)).toHaveCount(0)
  await save(page).click()

  await expect(outcome(page)).toHaveText(
    'Đã lưu. Dữ liệu của trang được đồng bộ từ lần mở trang đầu tiên sau khi bản này lên mạng. Đang đưa lên mạng, thường mất vài phút.',
  )
  expect(state.writes).toEqual([{ meta: ON, baseTree: BASE.tree }])
  await expect(section(page).getByText('Đang bật', { exact: true })).toBeVisible()
  await expect(section(page).getByRole('listitem')).toHaveText(['pin (khoá localStorage)'])
  await expect(editSync(page)).toBeFocused()
})

test('asks before a new name deletes the copies of the data, and keeps the text of who is not sure', async ({
  page,
}) => {
  const state = await mockApi(page, ON, { known: { hasCopies: true } })
  await openSync(page)
  await expect(page.getByText('Trang đã bật đồng bộ từ trước.')).toBeVisible()
  await expect(page.getByText('Đồng bộ chỉ bắt đầu khi')).toHaveCount(0)
  await expect(consent(page)).toHaveCount(0)
  await add(page, 'khoa-rieng', 'Cơ sở dữ liệu IndexedDB')
  await expect(consent(page)).not.toBeChecked()
  await expect(consent(page)).toHaveAccessibleDescription(
    /^Bạn thêm những tên này .*khoa-rieng \(cơ sở dữ liệu IndexedDB\).*docs-hub-backup không bị xoá.*mất máy là mất/,
  )
  // Only the new name: what the hub keeps was made without "pin".
  await expect(consent(page)).not.toHaveAccessibleDescription(/pin/)
  await save(page).click()
  await expect(consent(page)).toBeFocused()
  await expect(section(page).getByText('Đánh dấu ô này thì mới tiếp tục được.')).toBeVisible()

  // Without the name there is nothing to delete.
  await page.getByRole('button', { name: 'Bỏ khoa-rieng (cơ sở dữ liệu IndexedDB)', exact: true }).click()
  await expect(consent(page)).toHaveCount(0)
  await add(page, 'khoa-rieng', 'Cơ sở dữ liệu IndexedDB')

  await section(page).getByRole('button', { name: 'Chưa xoá, để sau' }).click()
  await expect(outcome(page)).toContainText('Chưa lưu và chưa xoá gì.')
  expect(state.writes).toEqual([])
  await editSync(page).click()
  await expect(list(page).getByRole('listitem')).toHaveCount(2)

  await consent(page).check()
  // The answer is for that name only.
  await add(page, 'token')
  await expect(consent(page)).not.toBeChecked()
  await consent(page).check()
  await save(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  expect(state.writes).toEqual([
    {
      meta: { ...ON, syncExclude: { localStorage: ['pin', 'token'], indexedDB: ['khoa-rieng'] } },
      baseTree: BASE.tree,
      deleteCopiesFor: ['indexedDB:khoa-rieng', 'localStorage:token'],
    },
  ])
})

test('asks in the form of a new version when the hub finds copies, and publishes with the answer', async ({ page }) => {
  const state = await mockApi(page, ON, {
    onWrite: async (route, count) => {
      if (count > 1) return false
      await askForConsent(route, ['localStorage:token'])
      return true
    },
  })
  await page.goto('/publish?slug=so-thu-chi')
  await page.getByText('Dán HTML', { exact: true }).click()
  await page.getByLabel('Mã HTML').fill('<!doctype html><title>Sổ</title><h1>Sổ</h1>')
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await syncTitle(page).click()
  await add(page, 'token')
  await page.getByRole('button', { name: 'Đăng phiên bản mới' }).click()

  await expect(consent(page)).toBeFocused()
  await expect(consent(page)).toHaveAccessibleDescription(/^Chưa ghi gì\. Bạn thêm những tên này .*token/)
  // Without the name there is nothing to ask, and nothing went wrong.
  const remove = page.getByRole('button', { name: 'Bỏ token (khoá localStorage)', exact: true })
  await remove.click()
  await expect(consent(page)).toHaveCount(0)
  await expect(page.getByRole('alert').filter({ hasText: /./ })).toHaveCount(0)
  await add(page, 'token')
  await expect(page.getByText('bấm “Sửa thông tin”')).toHaveCount(0)
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Cần sửa trước khi đăng' })).toHaveText(
    'Cần sửa trước khi đăng: Xác nhận xoá các bản dữ liệu.',
  )
  expect(state.writes).toHaveLength(1)
  await consent(page).check()
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByRole('heading', { name: 'Đã đăng phiên bản mới' })).toBeVisible()
  expect(state.writes[1]).toMatchObject({
    meta: { sync: true, syncExclude: { localStorage: ['pin', 'token'] } },
    deleteCopiesFor: ['localStorage:token'],
  })
})

test('says what is wrong with a name next to its field, and saves nothing that is only typed', async ({ page }) => {
  const state = await mockApi(page, ON)
  await openSync(page)
  const refused = async (name: string, reason: string) => {
    await add(page, name)
    await expect(nameField(page)).toBeFocused()
    await expect(nameField(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(nameField(page)).toHaveAccessibleDescription(new RegExp(`^${reason}`))
  }
  await refused('', 'Nhập tên cần giữ trên thiết bị\\.')
  await refused('pin', 'Tên này đã có trong danh sách\\.')
  await refused('x'.repeat(201), 'Dài quá: tối đa 200 ký tự\\.')
  await nameField(page).fill('token')
  await expect(nameField(page)).not.toHaveAttribute('aria-invalid')
  await save(page).click()
  await expect(nameField(page)).toBeFocused()
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên này chưa vào danh sách\. Bấm “Thêm tên”/)
  await expect(section(page).getByRole('alert')).toHaveText('Cần sửa trước khi lưu: Dữ liệu chỉ nằm trên thiết bị.')
  expect(state.writes).toEqual([])

  // Phone keyboards put a space behind a word: the owner says whether it belongs to the name.
  await add(page, 'token ')
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên đang gõ có khoảng trắng ở đầu hoặc cuối\./)
  await page.getByRole('button', { name: 'Bỏ phần thừa rồi thêm' }).click()
  await expect(addButton(page)).toBeFocused()
  // Copied from the code of the page with its quotes, or with a character that nobody sees.
  await add(page, '"token"')
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên đang gõ có dấu ngoặc hoặc dấu nháy bao quanh\./)
  await page.getByRole('button', { name: 'Bỏ phần thừa rồi thêm' }).click()
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên này đã có trong danh sách\./)
  await add(page, 'to\u200bken')
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên đang gõ có ký tự ẩn không nhìn thấy được\./)
  await add(page, ' mã')
  await page.getByRole('button', { name: 'Giữ nguyên rồi thêm' }).click()
  await expect(list(page).getByRole('listitem')).toHaveText([
    /^pin \(khoá localStorage\)/,
    /^token \(khoá localStorage\)/,
    /mã \(khoá localStorage, có khoảng trắng ở đầu hoặc cuối tên\)/,
  ])
  await save(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  expect(state.writes).toEqual([
    { meta: { ...ON, syncExclude: { localStorage: ['pin', 'token', ' mã'] } }, baseTree: BASE.tree },
  ])
})

test('takes a saved name off the list only with sync turned off', async ({ page }) => {
  const state = await mockApi(page, { ...ON, syncExclude: { localStorage: ['ma', 'pin'] } })
  await openSync(page)
  const remove = (name: string) => page.getByRole('button', { name: `Bỏ ${name} (khoá localStorage)`, exact: true })
  await expect(list(page).getByRole('listitem')).toHaveCount(2)
  await expect(remove('pin')).toHaveCount(0)
  await expect(section(page).getByText('Tên đã lưu không bỏ được khi đang bật đồng bộ.')).toBeVisible()
  // A name of this very change can go.
  await add(page, 'token')
  await remove('token').click()
  await expect(list(page).getByRole('listitem')).toHaveCount(2)

  await syncSwitch(page).uncheck()
  await expect(section(page).getByText('Sau khi lưu, hub ngừng đồng bộ dữ liệu của trang này')).toContainText(
    'Bạn bật lại được về sau.',
  )
  expect(await height(remove('ma'))).toBeGreaterThanOrEqual(44)
  await remove('ma').click()
  await expect(remove('pin')).toBeFocused()
  await expect(section(page).getByText('từ lần bật sau, dữ liệu đó được gửi lên hub')).toBeVisible()

  // Turned on again without saving, the hub would keep the name: it is on the list again, and stays there.
  await syncSwitch(page).check()
  await expect(list(page).getByRole('listitem')).toHaveText([/^ma /, /^pin /])
  await syncSwitch(page).uncheck()
  await expect(list(page).getByRole('listitem')).toHaveText([/^ma /, /^pin /])
  await remove('ma').click()
  await remove('pin').click()
  await expect(section(page).getByText('Danh sách đang trống.')).toBeVisible()
  await save(page).click()
  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  expect(state.writes).toEqual([{ meta: OFF, baseTree: BASE.tree }])
  await expect(section(page).getByText('Đang tắt', { exact: true })).toBeVisible()
})

test('says before saving that a page cannot sync', async ({ page }) => {
  const state = await mockApi(page, OFF, { files: ['ngsw.json'] })
  await openSync(page)
  await syncSwitch(page).check()
  await expect(syncSwitch(page)).toHaveAccessibleDescription(
    /^Không bật được đồng bộ dữ liệu vì trang có service worker Angular \("ngsw\.json"\)\./,
  )
  // It comes with the switch, not with an attempt to save: a screen reader has to say it by itself.
  await expect(page.locator('[aria-live="polite"]').filter({ hasText: 'service worker Angular' })).toHaveCount(1)
  await save(page).click()
  await expect(section(page).getByRole('alert')).toHaveText('Cần sửa trước khi lưu: Đồng bộ dữ liệu.')
  await expect(syncSwitch(page)).toBeFocused()

  // The deploy cannot put sync.js into such a file.
  await page.goto('/publish')
  const utf16 = Buffer.from('\ufeff<!doctype html><title>Sổ</title>', 'utf16le')
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'index.html', mimeType: 'text/html', buffer: utf16 })
  await syncTitle(page).click()
  await syncSwitch(page).check()
  await expect(syncSwitch(page)).toHaveAccessibleDescription(/^Không bật được .*"index\.html" lưu dạng UTF-16/)
  await page.getByRole('button', { name: 'Đăng trang' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Cần sửa' })).toContainText('Đồng bộ dữ liệu')
  await syncSwitch(page).uncheck()
  await expect(syncSwitch(page)).not.toHaveAttribute('aria-invalid')
  expect(state.writes).toEqual([])
})

test('shows names that page.json has lost, and a long name without sideways scrolling', async ({ page }) => {
  const long = 'x'.repeat(200)
  const known = { missingExclusions: [`indexedDB:${long}`] }
  const state = await mockApi(page, ON, { known })
  await page.goto('/pages/so-thu-chi')
  await expect(section(page).getByText('Đang tạm dừng, lý do ở mục “Dữ liệu đã lưu”.')).toBeVisible()
  await expect(section(page).getByRole('listitem')).toHaveCount(2)
  expect(await fitsWidth(page)).toBe(true)
  await openSync(page)
  await expect(list(page).getByRole('listitem').last()).toContainText('Đang thiếu trong page.json')
  expect(await fitsWidth(page)).toBe(true)
  for (const control of [addButton(page), nameField(page), page.getByLabel('Loại dữ liệu')]) {
    expect(await height(control)).toBeGreaterThanOrEqual(44)
  }
  await add(page, long, 'Cơ sở dữ liệu IndexedDB')
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên này đã có trong danh sách\./)
  await nameField(page).fill('')
  await save(page).click()
  await expect(outcome(page)).toContainText('Đã lưu. Dữ liệu của trang được đồng bộ từ lần mở trang đầu tiên')
  const both = { localStorage: ['pin'], indexedDB: [long] }
  expect(state.writes).toEqual([{ meta: { ...ON, syncExclude: both }, baseTree: BASE.tree }])
})

test('keeps a lost name, and one that was just added, when sync is turned off', async ({ page }) => {
  const state = await mockApi(page, ON, { known: { missingExclusions: ['indexedDB:khoa-rieng'] } })
  await openSync(page)
  await syncSwitch(page).uncheck()
  await expect(list(page).getByRole('listitem')).toHaveText([/^pin /, /^khoa-rieng .*Đang thiếu trong page\.json/])
  await save(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  // Left out here, the name would go off the list, and the key to the hub once the page syncs again.
  const both = { localStorage: ['pin'], indexedDB: ['khoa-rieng'] }
  expect(state.writes).toEqual([{ meta: { ...ON, sync: false, syncExclude: both }, baseTree: BASE.tree }])
})

test('shows a new name also after sync is turned off again', async ({ page }) => {
  await mockApi(page, OFF)
  await openSync(page)
  await syncSwitch(page).check()
  await add(page, 'pin')
  await syncSwitch(page).uncheck()
  await expect(list(page).getByRole('listitem')).toHaveText([/^pin /])
  // The list goes away with its last name: the focus stays in the form.
  await page.getByRole('button', { name: 'Bỏ pin (khoá localStorage)', exact: true }).click()
  await expect(list(page)).toHaveCount(0)
  await expect(syncSwitch(page)).toBeFocused()
})

test('adds a name while sync is turned off, so that the hub deletes what was uploaded by mistake', async ({ page }) => {
  const state = await mockApi(page, { ...ON, syncExclude: undefined }, { known: { hasCopies: true } })
  await openSync(page)
  await syncSwitch(page).uncheck()
  const notice = section(page).getByText('Sau khi lưu, hub ngừng đồng bộ dữ liệu của trang này')
  await expect(notice).toContainText('vẫn có thể được sao lưu vào repo docs-hub-backup trong vài giờ tới')
  await expect(page.getByText('Lỡ gửi lên mã PIN hay khoá riêng')).toContainText('hub xoá mọi bản đang giữ')
  await expect(consent(page)).toHaveCount(0)

  // Not with a name that is typed only: the copies would stay.
  await nameField(page).fill('pin')
  await save(page).click()
  await expect(nameField(page)).toHaveAccessibleDescription(/^Tên này chưa vào danh sách\./)
  await addButton(page).click()
  await consent(page).check()
  await save(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  expect(state.writes).toEqual([
    { meta: { ...ON, sync: false }, baseTree: BASE.tree, deleteCopiesFor: ['localStorage:pin'] },
  ])
})

test('turns sync off for a page with more files than the hub publishes', async ({ page }) => {
  const files = Array.from({ length: 501 }, (_, index) => `anh/${index}.png`)
  const state = await mockApi(page, ON, { files })
  await openSync(page)
  await syncSwitch(page).uncheck()
  await expect(syncSwitch(page)).not.toHaveAttribute('aria-invalid')
  await save(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  expect(state.writes).toEqual([{ meta: { ...ON, sync: false }, baseTree: BASE.tree }])
})

test('shows without a tap that text kept from an earlier visit turns sync on', async ({ page }) => {
  await mockApi(page, OFF)
  await page.goto('/publish')
  await expect(syncTitle(page)).toHaveText(/đang tắt$/)
  await syncTitle(page).click()
  await syncSwitch(page).check()
  await expect(syncTitle(page)).toHaveText(/đang bật$/)
  await page.reload()
  await expect(page.getByText('Đã giữ lại thông tin bạn đang điền.')).toBeVisible()
  await expect(syncTitle(page)).toHaveText(/đang bật$/)
  await expect(syncSwitch(page)).toBeVisible()
  await expect(syncSwitch(page)).toBeChecked()

  // In the form of a new version the fields are one level deeper.
  await page.goto('/publish?slug=so-thu-chi')
  await expect(syncTitle(page)).toBeHidden()
  await page.getByText('Sửa tiêu đề, dự án và thông tin khác').click()
  await syncTitle(page).click()
  await syncSwitch(page).check()
  await page.reload()
  await expect(syncTitle(page)).toHaveText(/đang bật$/)
  await expect(syncTitle(page)).toBeVisible()
  await expect(syncSwitch(page)).toBeVisible()
})

test('says that the list is too long also when no name can be added', async ({ page }) => {
  const names = Array.from({ length: 50 }, (_, index) => `k${index}`)
  const state = await mockApi(page, { ...OFF, syncExclude: { localStorage: names.slice(0, 49) } })
  await openSync(page)
  await syncSwitch(page).check()
  await add(page, 'pin')
  await syncSwitch(page).uncheck()
  await expect(nameField(page)).toHaveCount(0)
  // Another version adds a name meanwhile: the kept text comes back with 51.
  state.meta = { ...OFF, syncExclude: { localStorage: names } }
  await page.reload()
  await save(page).click()
  const problem = 'Mỗi loại tối đa 50 tên, mỗi tên tối đa 200 ký tự.'
  await expect(section(page).getByText(problem)).toBeVisible()
  await expect(page.getByRole('group', { name: 'Dữ liệu chỉ nằm trên thiết bị' })).toHaveAccessibleDescription(
    new RegExp(problem),
  )
  expect(state.writes).toEqual([])
})
