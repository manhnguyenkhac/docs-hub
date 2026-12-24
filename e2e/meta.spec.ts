import { expect, type Page, type Route, test } from '@playwright/test'

// Metadata section of a page (T4.6): reading, editing and archiving page.json. The API is mocked (invented data).

const BASE = { commit: 'a'.repeat(40), tree: 'b'.repeat(40) }
const NEWER = { commit: 'd'.repeat(40), tree: 'f'.repeat(40) }

const ENTRY = {
  slug: 'cai-dat',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: 'Khách hàng B',
  status: 'active',
  summary: 'Hướng dẫn từng bước',
  tags: ['máy chủ', 'cài đặt'],
  appliesTo: null,
  verifiedAt: '2026-11-05',
  searchText: 'cai dat may chu',
  visibility: 'link',
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
}
const META = {
  $schema: '../../schema/page.schema.json',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: 'Khách hàng B',
  status: 'active',
  summary: 'Hướng dẫn từng bước',
  tags: ['máy chủ', 'cài đặt'],
  verifiedAt: '2026-11-05',
  entry: 'index.html',
  spa: false,
  sync: true,
}

const apiError = (route: Route, status: number, code: string) =>
  route.fulfill({ status, json: { error: { code, message: code } } })

/** The commit of a saved change. */
const SAVED = 'c'.repeat(40)

/**
 * The page `cai-dat` with two HTML files; `onSave` may answer a PUT itself and return true. Like the hub, a saved
 * change is in the catalog and in the access rule when the answer arrives.
 */
async function mockApi(page: Page, onSave?: (route: Route, count: number) => Promise<boolean>, entry = ENTRY) {
  const state = {
    meta: META as Record<string, unknown>,
    base: BASE,
    /** Names that page.json has lost from its `syncExclude`. */
    missingExclusions: undefined as string[] | undefined,
    saves: [] as unknown[],
    entry,
    deploy: 'pending',
    /** What the hub answers about the access of a page that goes to another customer. */
    accessReset: 'done' as 'done' | 'pending',
  }
  await page.route('**/api/**', (route) => apiError(route, 404, 'not_found'))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [state.entry] } }))
  await page.route('**/api/pages/cai-dat/access', (route) =>
    route.fulfill({
      json: { slug: 'cai-dat', visibility: state.entry.visibility, hasPassword: false, links: [] },
    }),
  )
  // The version that a saved change makes, on top of the one that was there.
  await page.route('**/api/pages/cai-dat/versions?*', (route) => {
    const version = (commit: string, deployStatus: string, current: boolean) => ({
      commit,
      message: 'meta(cai-dat): Cài đặt máy chủ',
      createdAt: '2026-12-01T00:00:00.000Z',
      source: 'hub',
      deployStatus,
      current,
    })
    const made = state.saves.length > 0 ? [version(SAVED, state.deploy, true)] : []
    return route.fulfill({
      json: { versions: [...made, version(BASE.commit, 'live', made.length === 0)], nextPage: null },
    })
  })
  await page.route('**/api/pages/cai-dat/versions/*/files', (route) =>
    route.fulfill({
      json: {
        sha: state.base.tree,
        truncated: false,
        tree: ['page.json', 'site/index.html', 'site/phu-luc.html', 'site/404.html'].map((path) => ({
          path,
          type: 'blob',
          sha: 'e'.repeat(40),
          size: 10,
        })),
      },
    }),
  )
  await page.route('**/api/pages/cai-dat/meta', async (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { meta: state.meta, ...state.base, missingExclusions: state.missingExclusions } })
    }
    const saved = route.request().postDataJSON() as { meta: typeof META; customerChange?: string }
    state.saves.push(saved)
    if (await onSave?.(route, state.saves.length)) return
    const { title, type, project, customer = null, status, summary = null, tags, verifiedAt = null } = saved.meta
    // Like the hub: another customer needs an answer, and only a transfer resets the access.
    const before = (state.meta.customer as string | undefined) ?? null
    if (customer !== before && !saved.customerChange) {
      const error = { code: 'customer_change_required', message: 'x', customer: { from: before, to: customer } }
      return route.fulfill({ status: 409, json: { error } })
    }
    const transfer = customer !== before && saved.customerChange === 'transfer'
    const reset = transfer && state.accessReset === 'done' && state.entry.visibility !== 'gone'
    const visibility = reset ? 'private' : state.entry.visibility
    const row = { title, type, project, customer, status, summary, tags, verifiedAt, visibility }
    state.entry = { ...state.entry, ...row } as typeof ENTRY
    return route.fulfill({ json: { commit: SAVED, ...(transfer && { accessReset: state.accessReset }) } })
  })
  return state
}

const section = (page: Page) => page.getByRole('region', { name: 'Thông tin mô tả' })
const editButton = (page: Page) => section(page).getByRole('button', { name: 'Sửa thông tin' })
const saveButton = (page: Page) => section(page).getByRole('button', { name: 'Lưu thông tin' })
/** What the section says about the last change. The editor has a status of its own, before this one, until it closes. */
const outcome = (page: Page) => section(page).getByRole('status').last()
/** The customer field; the question below it names customers too. */
const customerField = (page: Page) => page.getByLabel('Khách hàng', { exact: true })
const question = (page: Page, name: string) => section(page).getByRole('radiogroup', { name })
const B_TO_D = 'Khách hàng đổi từ “Khách hàng B” sang “Khách hàng D”. Thay đổi này là:'
/** The names the owner answered for, sent with the answer. */
const NAMES = { from: 'Khách hàng B', to: 'Khách hàng D' }

test('shows page.json and saves a change with the version it started from', async ({ page }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  for (const text of ['Runbook', 'Khách hàng B', 'Hướng dẫn từng bước', 'máy chủ, cài đặt', '05/11/2026', 'Chưa có']) {
    await expect(section(page).getByText(text, { exact: true })).toBeVisible()
  }

  await editButton(page).click()
  await expect(page.getByLabel('Tiêu đề')).toBeFocused()
  await page.getByLabel('Tiêu đề').fill('Cài đặt máy chủ 2027')
  await page.getByLabel('Mô tả ngắn').fill('')
  await page.getByLabel('Thẻ').fill('máy chủ, #mới')
  await saveButton(page).click()

  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  const { summary: _, ...rest } = META
  expect(state.saves).toEqual([
    { meta: { ...rest, title: 'Cài đặt máy chủ 2027', tags: ['máy chủ', 'mới'] }, baseTree: BASE.tree },
  ])
  await expect(page.getByRole('heading', { level: 1, name: 'Cài đặt máy chủ 2027' })).toBeVisible()
  await expect(section(page).getByText('máy chủ, mới', { exact: true })).toBeVisible()
  await expect(editButton(page)).toBeFocused()
})

test('sends nothing when nothing changed or a field is wrong', async ({ page }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await saveButton(page).click()
  await expect(editButton(page)).toBeVisible()

  await editButton(page).click()
  await page.getByLabel('Dự án', { exact: true }).fill(' ')
  await saveButton(page).click()
  await expect(page.getByLabel('Dự án', { exact: true })).toBeFocused()
  await expect(page.getByLabel('Dự án', { exact: true })).toHaveAccessibleDescription(/^Nhập dự án/)
  await expect(section(page).getByText('Cần sửa trước khi lưu: Dự án.')).toBeVisible()
  expect(state.saves).toEqual([])
})

test('loads a newer version on a conflict and keeps what was typed', async ({ page }) => {
  const state = await mockApi(page, async (route, count) => {
    if (count > 1) return false
    await apiError(route, 409, 'page_changed')
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tiêu đề gõ trên điện thoại')
  await page.getByLabel('Áp dụng cho').fill('Hệ thống X')
  await saveButton(page).click()
  await expect(section(page).getByText('Trang vừa có một phiên bản khác')).toBeVisible()

  state.meta = { ...META, title: 'Tiêu đề từ máy tính', summary: 'Mô tả từ máy tính' }
  state.base = NEWER
  await section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' }).click()
  await expect(section(page).getByText('Phiên bản đó cũng đã sửa: Tiêu đề;')).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Tiêu đề gõ trên điện thoại')
  await expect(page.getByLabel('Mô tả ngắn')).toHaveValue('Mô tả từ máy tính')
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  expect(state.saves[1]).toEqual({
    meta: {
      ...META,
      title: 'Tiêu đề gõ trên điện thoại',
      summary: 'Mô tả từ máy tính',
      appliesTo: 'Hệ thống X',
    },
    baseTree: NEWER.tree,
  })
})

test('asks before the copies of the data are deleted when the hub has no note of what stays on the device', async ({
  page,
}) => {
  const exclusions = ['localStorage:pin', 'indexedDB:nhat-ky']
  const state = await mockApi(page, async (route) => {
    const { deleteCopiesFor } = route.request().postDataJSON() as { deleteCopiesFor?: string[] }
    if (deleteCopiesFor) return false
    const error = { code: 'copies_deletion_required', message: 'x', exclusions }
    await route.fulfill({ status: 409, json: { error } })
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tiêu đề mới')
  await saveButton(page).click()

  const consent = section(page).getByRole('checkbox', { name: 'Xoá mọi bản dữ liệu của trang mà hub đang giữ' })
  await expect(consent).toBeFocused()
  await expect(consent).not.toBeChecked()
  await expect(consent).toHaveAccessibleDescription(
    /^Chưa ghi gì\. .*pin \(khoá localStorage\).*nhat-ky \(cơ sở dữ liệu IndexedDB\).*mất máy là mất/,
  )
  // The live region of the form is always there; the question is not an error.
  await expect(section(page).getByRole('alert')).toBeEmpty()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  // Nothing more is sent without the answer.
  await saveButton(page).click()
  await expect(section(page).getByText('Đánh dấu ô này thì mới tiếp tục được.')).toBeVisible()
  await expect(consent).toBeFocused()
  expect(state.saves).toHaveLength(1)

  // Later: nothing is saved, and the text is still there. The question comes back only with the hub's answer.
  await section(page).getByRole('button', { name: 'Chưa xoá, để sau' }).click()
  await expect(outcome(page)).toContainText('Chưa lưu và chưa xoá gì.')
  await expect(editButton(page)).toBeFocused()
  await editButton(page).click()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Tiêu đề mới')
  await expect(consent).toHaveCount(0)
  expect(state.saves).toHaveLength(1)
  await saveButton(page).click()

  await consent.check()
  await expect(section(page).getByText('Đánh dấu ô này thì mới tiếp tục được.')).toHaveCount(0)
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  const saved = { meta: { ...META, title: 'Tiêu đề mới' }, baseTree: BASE.tree }
  expect(state.saves).toEqual([saved, saved, { ...saved, deleteCopiesFor: exclusions }])
})

test('does not call an agreed save unwritten when its answer got lost', async ({ page }) => {
  const exclusions = ['localStorage:pin']
  await mockApi(page, async (route, count) => {
    const error = { code: 'copies_deletion_required', message: 'x', exclusions }
    await (count === 1 ? route.fulfill({ status: 409, json: { error } }) : route.abort('connectionreset'))
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tiêu đề mới')
  await saveButton(page).click()
  await section(page).getByRole('checkbox', { name: 'Xoá mọi bản dữ liệu của trang mà hub đang giữ' }).check()
  await saveButton(page).click()
  await expect(section(page).getByRole('alert')).toContainText('chưa rõ đã lưu hay chưa')
  await expect(section(page).getByText('Chưa ghi gì.')).toHaveCount(0)
  await expect(section(page).getByRole('button', { name: 'Chưa xoá, để sau' })).toHaveCount(0)
})

test('follows a saved change until visitors get it', async ({ page }) => {
  await page.clock.install()
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Cài đặt máy chủ 2027')
  await saveButton(page).click()
  const status = outcome(page)
  await expect(status).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  state.deploy = 'live'
  await page.clock.runFor(11_000)
  await expect(status).toHaveText('Đã lưu. Trang đang chạy phiên bản này.')
  // The next edit starts without it.
  await editButton(page).click()
  await expect(section(page).getByText('Đã lưu.')).toHaveCount(0)
})

test('asks what another customer means, with nothing chosen, and keeps the access of a corrected name', async ({
  page,
}) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await expect(section(page).getByRole('radiogroup')).toHaveCount(0)
  await customerField(page).fill('Khách hàng D')
  const asked = question(page, B_TO_D)
  await expect(asked).toBeVisible()
  await expect(asked.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(asked.getByRole('radio', { name: 'Chỉ sửa tên khách' })).toHaveAccessibleDescription(
    'Trang vẫn của khách cũ: quyền truy cập, mật khẩu, link chia sẻ và dữ liệu ứng dụng đã lưu giữ nguyên.',
  )
  // The same customer again asks nothing; removing it asks as well.
  await customerField(page).fill('Khách hàng B')
  await expect(section(page).getByRole('radiogroup')).toHaveCount(0)
  await customerField(page).fill('')
  await expect(question(page, 'Trang không còn ghi khách hàng “Khách hàng B”. Thay đổi này là:')).toBeVisible()
  await customerField(page).fill('Khách hàng D')

  await saveButton(page).click()
  await expect(section(page).getByRole('alert')).toHaveText('Cần sửa trước khi lưu: Khách hàng.')
  await expect(asked).toBeFocused()
  await expect(asked).toHaveAttribute('aria-invalid', 'true')
  await expect(asked).toContainText('Chọn một trong hai để tiếp tục.')
  expect(state.saves).toEqual([])
  await asked.getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
  // An answer is for the names it was given for.
  await customerField(page).fill('Khách hàng E')
  await expect(section(page).getByRole('radio', { checked: true })).toHaveCount(0)
  await customerField(page).fill('Khách hàng D')
  await asked.getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()

  const access = page.getByRole('region', { name: 'Quyền truy cập' }).getByText(/^Mức truy cập: /)
  await expect(access).toHaveText('Mức truy cập: Link chia sẻ')
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  await expect(access).toHaveText('Mức truy cập: Link chia sẻ')
  expect(state.saves).toEqual([
    { meta: { ...META, customer: 'Khách hàng D' }, baseTree: BASE.tree, customerChange: 'rename', customer: NAMES },
  ])
})

test('says what a page loses when it goes to another customer, before and after saving', async ({ page }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await customerField(page).fill('Khách hàng D')
  const transfer = question(page, B_TO_D).getByRole('radio', { name: 'Giao cho khách khác' })
  await expect(transfer).toHaveAccessibleDescription(
    'Trang trở về Riêng tư, mật khẩu và link chia sẻ cũ ngừng hoạt động, dữ liệu ứng dụng đã lưu bị xoá khỏi hub và không hoàn tác được.',
  )
  await transfer.check()
  const access = page.getByRole('region', { name: 'Quyền truy cập' }).getByText(/^Mức truy cập: /)
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText(
    'Đã lưu. Quyền truy cập của trang về Riêng tư và dữ liệu ứng dụng đã lưu đã bị xoá; hãy đặt lại quyền nếu cần. Đang đưa lên mạng, thường mất vài phút.',
  )
  await expect(access).toHaveText('Mức truy cập: Riêng tư')
  expect(state.saves).toEqual([
    { meta: { ...META, customer: 'Khách hàng D' }, baseTree: BASE.tree, customerChange: 'transfer', customer: NAMES },
  ])
})

test('says to make the page private now when the hub could not reset its access yet', async ({ page }) => {
  const state = await mockApi(page)
  state.accessReset = 'pending'
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await customerField(page).fill('Khách hàng D')
  await question(page, B_TO_D).getByRole('radio', { name: 'Giao cho khách khác' }).check()
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText(
    'Đã lưu. Hub chưa đặt lại được quyền truy cập: mật khẩu và link chia sẻ của khách cũ có thể vẫn mở được trang. Mở mục Quyền truy cập và đặt trang về Riêng tư ngay. Đang đưa lên mạng, thường mất vài phút.',
  )
  const access = page.getByRole('region', { name: 'Quyền truy cập' }).getByText(/^Mức truy cập: /)
  await expect(access).toHaveText('Mức truy cập: Link chia sẻ')
})

test('keeps a page that was taken down gone with either answer', async ({ page }) => {
  const state = await mockApi(page, undefined, { ...ENTRY, visibility: 'gone' })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await customerField(page).fill('Khách hàng D')
  const asked = question(page, B_TO_D)
  await expect(asked.getByRole('radio', { name: 'Chỉ sửa tên khách' })).toHaveAccessibleDescription(
    'Trang vẫn của khách cũ: trạng thái Đã gỡ, mật khẩu, link chia sẻ và dữ liệu ứng dụng đã lưu giữ nguyên.',
  )
  await expect(asked.getByRole('radio', { name: 'Giao cho khách khác' })).toHaveAccessibleDescription(
    'Trang vẫn ở trạng thái Đã gỡ, mật khẩu và link chia sẻ cũ ngừng hoạt động, dữ liệu ứng dụng đã lưu bị xoá khỏi hub và không hoàn tác được.',
  )
  await expect(section(page).getByText('Riêng tư')).toHaveCount(0)
  await asked.getByRole('radio', { name: 'Giao cho khách khác' }).check()
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText(
    'Đã lưu. Trang vẫn ở trạng thái Đã gỡ. Dữ liệu ứng dụng đã lưu của trang đã bị xoá.',
  )
  expect(state.saves).toHaveLength(1)
  await expect(page.getByText('Trang đã được gỡ', { exact: true })).toBeVisible()
})

test('says what stops before data sync is turned off', async ({ page }) => {
  await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await section(page).getByText('Đồng bộ dữ liệu giữa các thiết bị').click()
  const sync = page.getByLabel('Đồng bộ dữ liệu trình duyệt')
  const warning = section(page).getByText('Sau khi lưu, hub ngừng đồng bộ dữ liệu của trang này')
  await expect(sync).toBeChecked()
  await expect(warning).toBeHidden()
  await sync.uncheck()
  await expect(warning).toContainText('bản mới nhất vẫn có thể được sao lưu vào repo docs-hub-backup trong vài giờ tới')
  await sync.check()
  await expect(warning).toBeHidden()
})

test('names what does not fit when the hub refuses a change', async ({ page }) => {
  await mockApi(page, async (route) => {
    const problems = [{ code: 'entry_missing', path: 'index.html' }]
    await route.fulfill({ status: 400, json: { error: { code: 'invalid_site', message: 'x', problems } } })
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tên khác')
  await saveButton(page).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'Máy chủ' })).toHaveText(
    'Máy chủ chưa nhận: Không có file mở đầu tiên "index.html" (phân biệt hoa thường).',
  )
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Tên khác')
})

test('archives the newest version when the page changed at the same moment', async ({ page }) => {
  const state = await mockApi(page, async (route, count) => {
    if (count > 1) return false
    await apiError(route, 409, 'page_changed')
    return true
  })
  await page.goto('/pages/cai-dat')
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(section(page).getByText('nên chưa đổi trạng thái.')).toBeVisible()
  state.meta = { ...META, title: 'Tiêu đề từ máy tính' }
  state.base = NEWER
  const again = section(page).getByRole('button', { name: 'Tải phiên bản mới nhất rồi lưu trữ trang' })
  expect((await again.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await again.click()
  await expect(outcome(page)).toContainText('Đã lưu trữ.')
  expect(state.saves[1]).toEqual({ meta: { ...state.meta, status: 'archived' }, baseTree: NEWER.tree })
  await expect(page.getByRole('heading', { level: 1, name: 'Tiêu đề từ máy tính' })).toBeVisible()
})

/** The hub saves the change, but its answer does not arrive or does not say so. */
const savedUnanswered = (state: { meta: unknown; base: typeof BASE }, saved: unknown) => {
  state.meta = saved
  state.base = NEWER
}

for (const [name, lose] of [
  ['gets lost', (route: Route) => route.abort('connectionreset')],
  ['does not tell', (route: Route) => apiError(route, 502, 'github_error')],
] as const) {
  test(`finds out whether a change was saved when the answer ${name}`, async ({ page }) => {
    const state = await mockApi(page, async (route, count) => {
      if (count === 1) savedUnanswered(state, route.request().postDataJSON().meta)
      await (count === 1 ? lose(route) : apiError(route, 409, 'page_changed'))
      return true
    })
    await page.goto('/pages/cai-dat')
    await editButton(page).click()
    await page.getByLabel('Tiêu đề').fill(' Cài đặt máy chủ 2027 ')
    await saveButton(page).click()
    const alert = section(page).getByRole('alert').filter({ hasText: 'lưu' })
    await expect(alert).toContainText('chưa rõ đã lưu hay chưa')

    // Saving again must not blame somebody else's version for our own change.
    await saveButton(page).click()
    await expect(alert).toHaveText('Lần lưu trước nhiều khả năng đã xong. Hãy tải bản mới nhất để kiểm tra.')

    await section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' }).click()
    await expect(outcome(page)).toHaveText('Đã lưu. Trang cập nhật sau ít phút.')
    await expect(editButton(page)).toBeFocused()
    expect(state.saves).toHaveLength(2)
  })
}

test('says which answer a save with a lost answer used when another one is chosen now', async ({ page }) => {
  const state = await mockApi(page, async (route, count) => {
    if (count === 1) savedUnanswered(state, route.request().postDataJSON().meta)
    await (count === 1 ? route.abort('connectionreset') : apiError(route, 409, 'page_changed'))
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await customerField(page).fill('Khách hàng D')
  const asked = question(page, B_TO_D)
  await asked.getByRole('radio', { name: 'Giao cho khách khác' }).check()
  await saveButton(page).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'lưu' })).toContainText('chưa rõ đã lưu hay chưa')
  await asked.getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
  await saveButton(page).click()
  await section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' }).click()
  await expect(outcome(page)).toHaveText(
    'Đã lưu. Hub đã dùng lựa chọn “Giao cho khách khác” của lần gửi trước, không phải lựa chọn đang chọn. Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay. Trang cập nhật sau ít phút.',
  )
  const meta = { ...META, customer: 'Khách hàng D' }
  expect(state.saves).toEqual([
    { meta, baseTree: BASE.tree, customerChange: 'transfer', customer: NAMES },
    { meta, baseTree: BASE.tree, customerChange: 'rename', customer: NAMES },
  ])
})

test('does not say which answer was used when two saves with lost answers sent different ones', async ({ page }) => {
  const state = await mockApi(page, async (route, count) => {
    if (count === 1) savedUnanswered(state, route.request().postDataJSON().meta)
    await route.abort('connectionreset')
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await customerField(page).fill('Khách hàng D')
  const asked = question(page, B_TO_D)
  const alert = section(page).getByRole('alert').filter({ hasText: 'lưu' })
  await asked.getByRole('radio', { name: 'Chỉ sửa tên khách' }).check()
  await saveButton(page).click()
  await expect(alert).toContainText('chưa rõ đã lưu hay chưa')
  // Either of the two may be the one that went through.
  await asked.getByRole('radio', { name: 'Giao cho khách khác' }).check()
  await saveButton(page).click()
  await expect.poll(() => state.saves.length).toBe(2)
  await expect(alert).toContainText('chưa rõ đã lưu hay chưa')
  await section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' }).click()
  await expect(outcome(page)).toHaveText(
    'Đã lưu. Nếu lần đó đã xong, hub đã dùng lựa chọn “Chỉ sửa tên khách” của lần gửi trước, không phải lựa chọn đang chọn. Khi đó quyền truy cập vẫn như cũ: nếu trang đã sang khách khác, mở mục Quyền truy cập và đặt trang về Riêng tư ngay. Trang cập nhật sau ít phút.',
  )
})

test('keeps saying that an earlier save may have gone through when a retry finds no network', async ({
  page,
  context,
}) => {
  const state = await mockApi(page, async (route, count) => {
    if (count === 1) savedUnanswered(state, route.request().postDataJSON().meta)
    await route.abort('connectionreset')
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tên mới')
  const alert = section(page).getByRole('alert').filter({ hasText: 'lưu' })
  await saveButton(page).click()
  await expect(alert).toContainText('chưa rõ đã lưu hay chưa')
  await context.setOffline(true)
  await saveButton(page).click()
  await expect(alert).toHaveText(
    'Không có kết nối mạng, chưa gửi gì. Lần lưu trước vẫn chưa rõ đã lưu hay chưa: khi có mạng, hãy tải bản mới nhất để kiểm tra.',
  )
  const reload = section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' })
  await expect(reload).toBeVisible()
  await context.setOffline(false)
  await reload.click()
  await expect(outcome(page)).toHaveText('Đã lưu. Trang cập nhật sau ít phút.')
  expect(state.saves).toHaveLength(1)
})

test('says that the page was given away although the save then failed', async ({ page }) => {
  // The hub found the page at the new customer already, reset its access, and then GitHub refused the commit.
  await mockApi(page, async (route) => {
    const error = { code: 'commit_refused', message: 'x', accessReset: 'done' }
    await route.fulfill({ status: 409, json: { error } })
    return true
  })
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await customerField(page).fill('Khách hàng D')
  await question(page, B_TO_D).getByRole('radio', { name: 'Giao cho khách khác' }).check()
  await saveButton(page).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'GitHub' })).toHaveText(
    'GitHub không cho hub ghi vào nhánh main của repo nội dung, nên chưa có gì thay đổi. Kiểm tra quy tắc bảo vệ nhánh của repo trên GitHub rồi thử lại. Dù vậy, hub đã làm theo lựa chọn “Giao cho khách khác”: mật khẩu và link chia sẻ cũ không còn mở được trang, dữ liệu ứng dụng đã lưu đã bị xoá. Hãy đặt lại quyền truy cập nếu cần.',
  )
})

test('sends nothing without a network and says so', async ({ page, context }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tên mới')
  await context.setOffline(true)
  await saveButton(page).click()
  await expect(section(page).getByRole('alert').filter({ hasText: 'chưa gửi' })).toHaveText(
    'Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.',
  )
  await expect(section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' })).toHaveCount(0)
  expect(state.saves).toEqual([])
  await context.setOffline(false)
})

test('keeps the text when a change with a lost answer was not saved', async ({ page }) => {
  let offline = false
  const state = await mockApi(page, async (route, count) => {
    if (count > 1) return false
    await route.abort('connectionreset')
    offline = true
    return true
  })
  await page.route('**/api/pages/cai-dat/meta', (route) =>
    offline && route.request().method() === 'GET' ? route.abort('connectionreset') : route.fallback(),
  )
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tên mới')
  await saveButton(page).click()
  const reload = section(page).getByRole('button', { name: 'Tải bản mới nhất, giữ phần đang gõ' })
  await reload.click()
  await expect(section(page).getByText('Không kết nối được tới hub.')).toBeVisible()
  offline = false
  await reload.click()
  await expect(section(page).getByRole('status').first()).toContainText('giữ phần bạn đang gõ')
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Tên mới')
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  expect(state.saves).toHaveLength(2)
})

test('does not say that archiving failed when the hub cannot tell', async ({ page }) => {
  const state = await mockApi(page, async (route, count) => {
    if (count > 2) return false
    // The second time the hub did it: the catalog says so when it is loaded again.
    if (count === 2) state.entry = { ...state.entry, status: 'archived' }
    await apiError(route, 502, 'github_error')
    return true
  })
  await page.goto('/pages/cai-dat')
  const unclear = section(page).getByText('chưa rõ đã đổi trạng thái hay chưa')
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(unclear).toBeVisible()
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(section(page).getByRole('button', { name: 'Bỏ lưu trữ' })).toBeVisible()
  await expect(unclear).toBeHidden()

  // Nothing was sent when only reading page.json failed.
  await page.route('**/api/pages/cai-dat/meta', (route) => apiError(route, 502, 'github_error'))
  await section(page).getByRole('button', { name: 'Bỏ lưu trữ' }).click()
  await expect(section(page).getByText('GitHub đang gặp lỗi. Hãy thử lại sau ít phút.')).toBeVisible()
  expect(state.saves).toHaveLength(2)
})

test('does not say that a page taken down opens after archiving', async ({ page }) => {
  await mockApi(page, undefined, { ...ENTRY, visibility: 'gone' })
  await page.goto('/pages/cai-dat')
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(outcome(page)).toContainText('Đã lưu trữ. Trang vẫn đang gỡ, không ai mở được')
  await expect(outcome(page)).not.toContainText('mở được như cũ')
})

test('archives and brings back without touching the other fields', async ({ page }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  // Changed on a computer after the catalog was loaded: the action must not undo it.
  state.meta = { ...META, title: 'Tiêu đề từ máy tính' }
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(outcome(page)).toContainText('Đã lưu trữ.')
  await expect(section(page).getByText('Lưu trữ', { exact: true })).toBeVisible()
  expect(state.saves).toEqual([{ meta: { ...state.meta, status: 'archived' }, baseTree: BASE.tree }])

  state.meta = { ...state.meta, status: 'archived' }
  state.base = NEWER
  await section(page).getByRole('button', { name: 'Bỏ lưu trữ' }).click()
  await expect(section(page).getByText('Đang dùng', { exact: true })).toBeVisible()
  expect(state.saves[1]).toEqual({ meta: { ...state.meta, status: 'active' }, baseTree: NEWER.tree })
})

test('explains an archive that failed and lets the owner try again', async ({ page }) => {
  const state = await mockApi(page, async (route, count) => {
    if (count > 1) return false
    await apiError(route, 429, 'github_busy')
    return true
  })
  await page.goto('/pages/cai-dat')
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(section(page).getByText('GitHub đang giới hạn số lần ghi.')).toBeVisible()
  await expect(section(page).getByText('Đang dùng', { exact: true })).toBeVisible()
  await section(page).getByRole('button', { name: 'Lưu trữ trang' }).click()
  await expect(outcome(page)).toContainText('Đã lưu trữ.')
  expect(state.saves).toHaveLength(2)
})

test('checks the first page and the app mode against the files of the page', async ({ page }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await section(page).getByText('Nâng cao: file mở đầu tiên').click()
  await expect(page.getByLabel('File mở đầu tiên').getByRole('option')).toHaveText([
    'index.html',
    'phu-luc.html',
    '404.html',
  ])
  // The page already syncs its data, so the switch stays usable.
  await expect(page.getByLabel('Đồng bộ dữ liệu trình duyệt')).toBeChecked()
  await expect(page.getByLabel('Đồng bộ dữ liệu trình duyệt')).toBeEnabled()
  await page.getByLabel('Ứng dụng một trang (SPA)').check()
  await expect(section(page).getByText('Ứng dụng một trang không được có "404.html" ở gốc.')).toBeVisible()
  await saveButton(page).click()
  await expect(section(page).getByText('Cần sửa trước khi lưu: Ứng dụng một trang.')).toBeVisible()
  expect(state.saves).toEqual([])

  await page.getByLabel('Ứng dụng một trang (SPA)').uncheck()
  await page.getByLabel('File mở đầu tiên').selectOption('phu-luc.html')
  await saveButton(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  expect(state.saves).toEqual([{ meta: { ...META, entry: 'phu-luc.html' }, baseTree: BASE.tree }])
})

test('keeps typed text across a reload, and drops it on request', async ({ page }) => {
  await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Đang gõ dở')
  await page.reload()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Đang gõ dở')
  await expect(section(page).getByText('Đã giữ lại phần bạn gõ lần trước')).toHaveCount(0)
  await section(page).getByRole('button', { name: 'Bỏ thay đổi' }).click()
  await page.reload()
  await expect(editButton(page)).toBeVisible()
  await expect(page.getByLabel('Tiêu đề')).toBeHidden()
})

test('names the fields a newer version changed when typed text comes back', async ({ page }) => {
  const state = await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await page.getByLabel('Tiêu đề').fill('Tiêu đề gõ trên điện thoại')
  await page.getByLabel('Áp dụng cho').fill('Hệ thống X')
  // Meanwhile a computer pushes a version that changes the title as well.
  state.meta = { ...META, title: 'Tiêu đề từ máy tính', summary: 'Mô tả từ máy tính' }
  state.base = NEWER
  await page.reload()
  await expect(section(page).getByRole('status').first()).toHaveText(
    'Đã giữ lại phần bạn gõ lần trước, nhưng trang đã có phiên bản mới hơn. Phiên bản đó cũng đã sửa: Tiêu đề; form đang giữ phần bạn gõ. Kiểm tra lại rồi lưu.',
  )
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Tiêu đề gõ trên điện thoại')
  await expect(page.getByLabel('Mô tả ngắn')).toHaveValue('Mô tả từ máy tính')
  await saveButton(page).click()
  await expect(outcome(page)).toHaveText('Đã lưu. Đang đưa lên mạng, thường mất vài phút.')
  expect(state.saves).toEqual([
    {
      meta: { ...META, title: 'Tiêu đề gõ trên điện thoại', summary: 'Mô tả từ máy tính', appliesTo: 'Hệ thống X' },
      baseTree: NEWER.tree,
    },
  ])
})

test('saves without a change when page.json has lost names of its list, and looks at the sync again', async ({
  page,
}) => {
  const state = await mockApi(page)
  state.missingExclusions = ['localStorage:pin']
  await page.route('**/api/pages/cai-dat/snapshots', (route) => {
    const missingExclusions = state.saves.length === 0 ? state.missingExclusions : undefined
    return route.fulfill({ json: { sync: true, missingExclusions, snapshots: [] } })
  })
  await page.goto('/pages/cai-dat')
  const paused = page.getByText('Đồng bộ của trang đang tạm dừng.')
  await expect(paused).toBeVisible()
  await editButton(page).click()
  await saveButton(page).click()
  await expect(outcome(page)).toContainText('Đã lưu.')
  // With the names, so that page.json itself shows whether a save went through.
  expect(state.saves).toEqual([{ meta: { ...META, syncExclude: { localStorage: ['pin'] } }, baseTree: BASE.tree }])
  await expect(paused).toHaveCount(0)
})

test('says why page.json cannot be read and offers a retry', async ({ page }) => {
  await mockApi(page)
  let fail = true
  await page.route('**/api/pages/cai-dat/meta', (route) =>
    fail
      ? apiError(route, 503, 'github_not_configured')
      : route.fulfill({ json: { meta: { ...META, title: 'Đọc được rồi' }, ...BASE } }),
  )
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  await expect(section(page).getByText('Hub chưa được nối với GitHub')).toBeVisible()
  fail = false
  await section(page).getByRole('button', { name: 'Thử lại' }).click()
  await expect(page.getByLabel('Tiêu đề')).toHaveValue('Đọc được rồi')
})

test('type and status share a row, and get a row each when the text is twice as large', async ({ page }) => {
  await mockApi(page)
  await page.goto('/pages/cai-dat')
  await editButton(page).click()
  const type = page.getByLabel('Loại trang')
  const status = page.getByLabel('Trạng thái')
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 })
    expect((await type.boundingBox())?.y).toBe((await status.boundingBox())?.y)
  }
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  expect((await status.boundingBox())?.y).toBeGreaterThan((await type.boundingBox())?.y ?? Number.POSITIVE_INFINITY)
  expect((await type.boundingBox())?.width).toBeGreaterThan(200)
})

test('leads to a new version, at touch size and without sideways scrolling', async ({ page }) => {
  await mockApi(page)
  await page.goto('/pages/cai-dat')
  const controls = [
    section(page).getByRole('link', { name: 'Đăng phiên bản mới' }),
    editButton(page),
    section(page).getByRole('button', { name: 'Lưu trữ trang' }),
  ]
  for (const control of controls) expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await editButton(page).click()
  await page.getByLabel('Mô tả ngắn').fill('x'.repeat(300))
  for (const control of [saveButton(page), section(page).getByRole('button', { name: 'Bỏ thay đổi' })]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
  await section(page).getByRole('button', { name: 'Bỏ thay đổi' }).click()
  await controls[0]?.click()
  await expect(page).toHaveURL(/\/publish\?slug=cai-dat$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Đăng phiên bản mới' })).toBeVisible()
})
