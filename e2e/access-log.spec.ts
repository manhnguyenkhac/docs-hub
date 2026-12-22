import { expect, type Page, test } from '@playwright/test'

// The owner's access log (T4.8). The hub API is mocked (invented data); its filters and paging are covered by
// apps/hub/worker/routes/access-log.test.ts, what the gate writes by apps/gate/src/server/gate.test.ts.

const catalogEntry = (slug: string, title: string, visibility: string) => ({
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
  searchText: '',
  visibility,
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
})
const PAGES = [
  catalogEntry('so-tay', 'Sổ tay nhân sự', 'password'),
  catalogEntry('cai-dat', 'Cài đặt máy chủ', 'private'),
  catalogEntry('vuon-rau', 'Vườn rau', 'public'),
]

interface Entry {
  id: number
  slug: string
  title: string | null
  kind: 'owner' | 'password' | 'link' | 'denied'
  path: string
  at: string
}
/** 09:00 on 22/12/2026 in Vietnam. */
const NOW = Date.parse('2026-12-22T02:00:00.000Z')
const entry = (id: number, minutesAgo: number, fields: Partial<Entry> = {}): Entry => ({
  id,
  slug: 'cai-dat',
  title: PAGES.find(({ slug }) => slug === (fields.slug ?? 'cai-dat'))?.title ?? null,
  kind: 'owner',
  path: '/',
  at: new Date(NOW - minutesAgo * 60_000).toISOString(),
  ...fields,
})
const LOG = [
  entry(6, 1, { slug: 'so-tay', kind: 'password' }),
  entry(5, 2, { slug: 'so-tay', kind: 'denied', path: '/__hub/login' }),
  entry(4, 90, { path: '/b%C3%A0i-1.html' }),
  entry(3, 10 * 60, { slug: 'so-tay', kind: 'denied' }),
  entry(2, 3 * 24 * 60, { slug: 'da-xoa', kind: 'link' }),
]

interface Hub {
  log: Entry[]
  perAnswer: number
  /** How the next requests for the log end. */
  answer: 'ok' | 'error' | 'offline' | 'signed-out'
  /** Query of every request for the log. */
  asked: string[]
}

async function mockHub(page: Page, log: Entry[] = LOG, perAnswer = 50): Promise<Hub> {
  const hub: Hub = { log, perAnswer, answer: 'ok', asked: [] }
  await page.clock.setFixedTime(NOW)
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: { code: 'not_found' } } }))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: PAGES } }))
  await page.route(/\/api\/access-log(\?|$)/, (route) => {
    const query = new URL(route.request().url()).searchParams
    hub.asked.push(query.toString())
    if (hub.answer === 'offline') return route.abort('internetdisconnected')
    if (hub.answer === 'error') return route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } })
    if (hub.answer === 'signed-out') return route.fulfill({ status: 401, json: { error: { code: 'unauthorized' } } })
    const matching = hub.log.filter(
      ({ slug, kind }) =>
        (!query.has('slug') || slug === query.get('slug')) && (!query.has('kind') || kind === query.get('kind')),
    )
    const start = matching.findIndex(({ id }) => `cursor-${id}` === query.get('before')) + 1
    const entries = matching.slice(start, start + hub.perAnswer)
    const next = start + hub.perAnswer < matching.length ? `cursor-${entries.at(-1)?.id}` : null
    return route.fulfill({ json: { entries, next } })
  })
  return hub
}

const day = (page: Page, name: string) => page.getByRole('region', { name })
const pageFilter = (page: Page) => page.getByRole('combobox', { name: 'Trang' })
const kindFilter = (page: Page) => page.getByRole('combobox', { name: 'Loại lượt' })
const more = (page: Page) => page.getByRole('button', { name: 'Tải thêm' })
const alert = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/ })

test('lists visits and refusals by day, with the page, the way in, the path and the time', async ({ page }) => {
  await mockHub(page)
  await page.goto('/access-log')
  await expect(page.getByRole('heading', { level: 1, name: 'Nhật ký truy cập' })).toBeVisible()
  await expect(page).toHaveTitle('Nhật ký truy cập · docs-hub')
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Hôm nay, 22/12/2026',
    'Hôm qua, 21/12/2026',
    '19/12/2026',
  ])
  await expect(day(page, 'Hôm nay, 22/12/2026').getByRole('listitem')).toHaveText([
    'Sổ tay nhân sựMật khẩu08:59',
    'Sổ tay nhân sựBị từ chối · khi gửi mật khẩu08:58',
    'Cài đặt máy chủChủ sở hữu · /bài-1.html07:30',
  ])
  await expect(day(page, 'Hôm qua, 21/12/2026').getByRole('listitem')).toHaveText(['Sổ tay nhân sựBị từ chối23:00'])
  // A page that was removed: its slug, and nothing to open.
  const removed = day(page, '19/12/2026').getByRole('listitem')
  await expect(removed).toHaveText(['da-xoaLink chia sẻ09:00'])
  await expect(removed.getByRole('link')).toHaveCount(0)
  await expect(page.getByText('5 lượt', { exact: true })).toBeVisible()
  await expect(page.getByText('Đã hết nhật ký.')).toBeVisible()

  const row = day(page, 'Hôm nay, 22/12/2026').getByRole('listitem').last()
  expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  // The whole row opens the page's screen, not only its name.
  await row.click({ position: { x: 8, y: 8 } })
  await expect(page).toHaveURL(/\/pages\/cai-dat$/)
})

test('filters by page and by kind, and keeps both in the URL', async ({ page }) => {
  const hub = await mockHub(page)
  await page.goto('/access-log')
  await expect(pageFilter(page).getByRole('option')).toHaveText([
    'Tất cả trang',
    'Cài đặt máy chủ',
    'Sổ tay nhân sự',
    'Vườn rau',
  ])
  for (const filter of [pageFilter(page), kindFilter(page)]) {
    expect((await filter.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  await kindFilter(page).selectOption('Bị từ chối')
  await expect(page).toHaveURL(/\/access-log\?kind=denied$/)
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('time') })).toHaveCount(2)
  await pageFilter(page).selectOption('Sổ tay nhân sự')
  await expect(page).toHaveURL(/kind=denied&slug=so-tay$/)

  await page.reload()
  await expect(kindFilter(page)).toHaveValue('denied')
  await expect(pageFilter(page)).toHaveValue('so-tay')
  // One page: its name is not repeated in every row.
  await expect(day(page, 'Hôm nay, 22/12/2026').getByRole('listitem')).toHaveText(['Bị từ chốikhi gửi mật khẩu08:58'])
  expect(hub.asked.at(-1)).toBe('slug=so-tay&kind=denied')
  await page.getByRole('link', { name: 'Quản lý trang này' }).click()
  await expect(page).toHaveURL(/\/pages\/so-tay$/)
})

test('an old bookmark with a wrong value opens the log without that filter', async ({ page }) => {
  const hub = await mockHub(page)
  await page.goto('/access-log?slug=Sai_Slug&kind=denied')
  await expect(page.getByText('2 lượt', { exact: true })).toBeVisible()
  // React's strict mode mounts twice in development, so there can be two requests.
  expect([...new Set(hub.asked)]).toEqual(['kind=denied'])
})

test('loads older entries on demand and says when a part fails', async ({ page }) => {
  const hub = await mockHub(page, LOG, 2)
  await page.goto('/access-log')
  await expect(page.getByText('2 lượt mới nhất')).toBeVisible()
  expect((await more(page).boundingBox())?.height).toBeGreaterThanOrEqual(44)

  hub.answer = 'error'
  await more(page).click()
  await expect(alert(page)).toHaveText('Không tải được các lượt cũ hơn. Vui lòng thử lại.')
  await expect(page.getByText('2 lượt mới nhất')).toBeVisible()
  // The list itself is as fresh as before.
  await expect(page.getByText('Chưa kiểm tra lại được với hub')).toHaveCount(0)

  hub.answer = 'ok'
  await more(page).click()
  await expect(page.getByText('4 lượt mới nhất')).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
  await more(page).click()
  await expect(page.getByText('5 lượt', { exact: true })).toBeVisible()
  await expect(more(page)).toHaveCount(0)
  await expect(page.getByText('Đã hết nhật ký.')).toBeFocused()
  expect(hub.asked.slice(-2)).toEqual(['before=cursor-5', 'before=cursor-3'])
})

test('explains an empty log, a filter that matches nothing and a public page', async ({ page }) => {
  const hub = await mockHub(page, [])
  await page.goto('/access-log')
  await expect(page.getByText('Chưa có lượt nào được ghi.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Xoá bộ lọc' })).toHaveCount(0)

  hub.log = LOG
  await pageFilter(page).selectOption('Vườn rau')
  await expect(page.getByText('Không có lượt nào được ghi khớp bộ lọc.')).toBeVisible()
  await expect(page.getByText('Trang đang ở mức Công khai nên các lượt mở không được ghi.')).toBeVisible()
  // No row is not proof that nobody opened the page.
  await pageFilter(page).selectOption('Cài đặt máy chủ')
  await kindFilter(page).selectOption('Link chia sẻ')
  await expect(
    page.getByText('Chưa chắc là không ai mở: xem “Nhật ký ghi những gì?” ở trên.', { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click()
  await expect(page).toHaveURL(/\/access-log$/)
  await expect(pageFilter(page)).toHaveValue('')
  await expect(kindFilter(page)).toHaveValue('')
})

test('says what the log contains and what it leaves out', async ({ page }) => {
  await mockHub(page)
  await page.goto('/access-log')
  await expect(page.getByText('Giữ 180 ngày, lượt bị từ chối 14 ngày.')).toBeVisible()
  await page.getByText('Nhật ký ghi những gì?').click()
  await expect(page.getByText('Không có dòng nào chưa chắc là không ai mở.')).toBeVisible()
  const facts = page.getByRole('group').getByRole('listitem')
  for (const fact of [
    'mức Công khai',
    'script và công cụ tải',
    'file không phải HTML',
    'khi form đang bị khoá',
    'quá 3 lượt mỗi phút',
    'một dòng trong 10 phút',
    'chính bạn khi mở thẳng trang',
    'địa chỉ IP',
  ]) {
    await expect(facts.filter({ hasText: fact })).toBeVisible()
  }
})

test('says that there is no network or that the hub failed, and tries again', async ({ page }) => {
  const hub = await mockHub(page)
  hub.answer = 'offline'
  await page.goto('/access-log')
  await expect(page.getByText('Đang tải nhật ký…')).toBeAttached()
  await expect(alert(page)).toHaveText('Không có kết nối mạng. Kiểm tra mạng rồi thử lại.')
  hub.answer = 'error'
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(alert(page)).toHaveText('Không tải được nhật ký truy cập. Vui lòng thử lại.')
  hub.answer = 'ok'
  await page.getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByText('5 lượt', { exact: true })).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
})

test('keeps the list when it cannot be read again, marked as possibly old', async ({ page }) => {
  const hub = await mockHub(page)
  await page.goto('/access-log')
  await expect(page.getByText('5 lượt', { exact: true })).toBeVisible()
  hub.answer = 'offline'
  await page.clock.setFixedTime(NOW + 60_000)
  // Coming back to the app does not read the log again: with one kind over all pages that can be costly.
  const asked = hub.asked.length
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
  await page.getByRole('link', { name: 'Danh mục' }).click()
  await expect(page.getByRole('searchbox', { name: 'Tìm trang' })).toBeVisible()
  expect(hub.asked).toHaveLength(asked)
  // Coming back to the screen does.
  await page.goBack()
  await expect(page.getByText('Chưa kiểm tra lại được với hub: nhật ký dưới đây có thể đã cũ.')).toBeVisible()
  await expect(page.getByText('5 lượt', { exact: true })).toBeVisible()
  hub.answer = 'ok'
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click()
  await expect(page.getByText('có thể đã cũ')).toHaveCount(0)
})

test('goes to the login screen without a session, also when it ends while the log is open', async ({ page }) => {
  const hub = await mockHub(page)
  await page.goto('/access-log')
  await expect(page.getByText('5 lượt', { exact: true })).toBeVisible()
  await page.route('**/api/me', (route) => route.fulfill({ status: 401, json: { error: { code: 'unauthorized' } } }))
  hub.answer = 'signed-out'
  await kindFilter(page).selectOption('Bị từ chối')
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/access-log')
  await expect(page).toHaveURL(/\/login$/)
})

test('is one tap away from the settings and from the access section of a page', async ({ page }) => {
  await mockHub(page)
  await page.goto('/settings')
  const fromSettings = page.getByRole('region', { name: 'Nhật ký truy cập' }).getByRole('link', { name: 'Xem nhật ký' })
  expect((await fromSettings.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await fromSettings.click()
  await expect(page).toHaveURL(/\/access-log$/)

  await page.goto('/pages/so-tay')
  const fromPage = page
    .getByRole('region', { name: 'Quyền truy cập' })
    .getByRole('link', { name: 'Xem nhật ký truy cập' })
  expect((await fromPage.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await fromPage.click()
  await expect(page).toHaveURL(/\/access-log\?slug=so-tay$/)
  await expect(pageFilter(page)).toHaveValue('so-tay')
  await expect(page.getByText('3 lượt', { exact: true })).toBeVisible()
})

test('fits 320 px with text twice as large, long names and paths included', async ({ page }) => {
  await mockHub(page, [
    entry(2, 1, { title: `Trang${'dài'.repeat(40)}`, kind: 'denied', path: `/${'x'.repeat(99)}` }),
    entry(1, 2, { slug: 'a'.repeat(28), title: null }),
  ])
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/access-log')
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await page.getByText('Nhật ký ghi những gì?').click()
  await expect(page.getByText('2 lượt', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
