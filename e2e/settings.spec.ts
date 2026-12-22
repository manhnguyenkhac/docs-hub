import { expect, type Page, test } from '@playwright/test'

// API tokens on the settings screen (T4.7). The hub API is mocked (invented data); the rules are covered by
// apps/hub/worker/routes/tokens.test.ts and apps/hub/worker/auth/api-token.test.ts.

interface Token {
  id: number
  name: string
  scopes: string[]
  lastUsedAt: string | null
  revokedAt: string | null
}
const token = (id: number, name: string, fields: Partial<Token> = {}): Token => ({
  id,
  name,
  scopes: ['pages:write'],
  lastUsedAt: null,
  revokedAt: null,
  ...fields,
})

const SECRET = `dhp_${'B'.repeat(43)}`

interface Hub {
  tokens: Token[]
  calls: [method: string, path: string, body: unknown][]
  fail?: boolean
  /** The next change is made, but its answer is lost on the way. */
  loseNext?: boolean
  /** The answer to the next change waits for this. */
  holdNext?: Promise<void>
}

async function openSettings(page: Page, tokens: Token[] = [], fail = false): Promise<Hub> {
  const hub: Hub = { tokens, calls: [], fail }
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: { code: 'not_found' } } }))
  await page.route('**/api/me', (route) => route.fulfill({ json: { name: 'Chủ sở hữu', image: null } }))
  await page.route(/\/api\/tokens(\/\d+)?$/, async (route) => {
    const request = route.request()
    if (hub.fail) return route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } })
    if (request.method() === 'GET') return route.fulfill({ json: { tokens: hub.tokens } })
    const path = new URL(request.url()).pathname
    const body = request.postDataJSON() as { name: string; scopes: string[] }
    hub.calls.push([request.method(), path, body])
    const hold = hub.holdNext
    hub.holdNext = undefined
    await hold
    const lose = hub.loseNext
    hub.loseNext = false
    if (request.method() === 'POST') {
      const info = token(50, body.name, { scopes: body.scopes })
      hub.tokens = [info, ...hub.tokens]
      return lose ? route.abort('connectionreset') : route.fulfill({ json: { token: SECRET, info } })
    }
    hub.tokens = hub.tokens.map((entry) =>
      path.endsWith(`/${entry.id}`) ? { ...entry, revokedAt: new Date().toISOString() } : entry,
    )
    return lose ? route.abort('connectionreset') : route.fulfill({ json: { tokens: hub.tokens } })
  })
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Cài đặt' })).toBeVisible()
  await expect(page).toHaveTitle('Cài đặt · docs-hub')
  return hub
}

const section = (page: Page) => page.getByRole('region', { name: 'Token API' })

test('creates a token with chosen scopes and shows it once', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const hub = await openSettings(page)
  await expect(section(page).getByText('Không có token nào đang dùng được.')).toBeVisible()
  const create = section(page).getByRole('button', { name: 'Tạo token' })
  await expect(create).toBeDisabled()
  await section(page).getByRole('textbox', { name: 'Tên token' }).fill(' Máy ở nhà ')
  await expect(create).toBeDisabled()
  // Only scopes that some endpoint accepts are offered, each with its meaning.
  await expect(section(page).getByRole('checkbox')).toHaveCount(2)
  await section(page).getByRole('checkbox', { name: 'Đăng và sửa trang' }).check()
  await create.click()

  const result = section(page).getByRole('group', { name: 'Token đã tạo' })
  await expect(result).toBeFocused()
  await expect(result).toContainText(SECRET)
  await expect(result).toContainText('chỉ hiện một lần')
  await expect(result.getByRole('button', { name: 'Chia sẻ' })).toHaveCount(0)
  expect(hub.calls).toEqual([['POST', '/api/tokens', { name: 'Máy ở nhà', scopes: ['pages:write'] }]])
  const width = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
  await result.getByRole('button', { name: 'Sao chép' }).click()
  await expect(result.getByRole('status')).toHaveText('Đã sao chép.')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SECRET)

  await expect(section(page).getByRole('list', { name: 'Token đang dùng được' })).toContainText('Máy ở nhà')
  await result.getByRole('button', { name: 'Đã lưu, ẩn đi' }).click()
  await expect(page.getByText(SECRET)).toHaveCount(0)
  await expect(page.locator(':focus')).toContainText('Tạo token')
  await page.reload()
  await expect(section(page).getByText('Máy ở nhà')).toBeVisible()
  await expect(page.getByText(SECRET)).toHaveCount(0)
})

test('lists tokens and revokes one after a confirmation', async ({ page }) => {
  const hub = await openSettings(page, [
    token(3, 'Repo nội dung', { scopes: ['deploys:report'], lastUsedAt: '2026-12-02T03:04:00.000Z' }),
    token(2, 'Máy tính ở nhà'),
    token(1, 'Máy cũ', { revokedAt: '2026-11-01T00:00:00.000Z' }),
  ])
  const active = section(page).getByRole('list', { name: 'Token đang dùng được' })
  await expect(active.getByRole('listitem')).toHaveCount(2)
  await expect(active.getByRole('listitem').first()).toContainText(
    /Báo kết quả deploy · dùng lần cuối 02\/12\/2026 \d{2}:\d{2}/,
  )
  await expect(active.getByRole('listitem').last()).toContainText('Đăng và sửa trang · chưa dùng lần nào')

  const revoke = active.getByRole('button', { name: 'Thu hồi Máy tính ở nhà' })
  expect((await revoke.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await revoke.click()
  const dialog = page.getByRole('dialog', { name: 'Thu hồi token “Máy tính ở nhà”?' })
  await dialog.getByRole('button', { name: 'Huỷ' }).click()
  expect(hub.calls).toEqual([])
  await revoke.click()
  await dialog.getByRole('button', { name: 'Thu hồi', exact: true }).click()
  await expect(active.getByRole('listitem')).toHaveCount(1)
  // The revoked row is gone: the focus is on the list it was in.
  await expect(page.locator(':focus')).toContainText('Repo nội dung')
  await section(page).getByText('Token đã thu hồi (2)').click()
  await expect(section(page).getByRole('list', { name: 'Token đã thu hồi' })).toContainText('Máy tính ở nhà')
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['DELETE /api/tokens/2'])
})

test('explains errors and offers a retry', async ({ page }) => {
  const hub = await openSettings(page, [token(1, 'Máy tính ở nhà')], true)
  await expect(section(page).getByRole('alert').filter({ hasText: 'Không tải' })).toHaveText(
    'Không tải được danh sách token. Vui lòng thử lại.',
  )
  await section(page).getByRole('textbox', { name: 'Tên token' }).fill('Máy mới')
  await section(page).getByRole('checkbox', { name: 'Đăng và sửa trang' }).check()
  await section(page).getByRole('button', { name: 'Tạo token' }).click()
  // The hub failed while making it, and the list cannot be read: the token may exist.
  await expect(section(page).getByRole('alert').filter({ hasText: 'không rõ' })).toHaveText(
    'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ token đã được tạo chưa. Danh sách token chưa tải được: khi có mạng, bấm “Thử lại” ở danh sách bên dưới để xem hub đang có gì trước khi tạo lại.',
  )
  await expect(section(page).getByRole('textbox', { name: 'Tên token' })).toHaveValue('Máy mới')

  // The list is read again after the failure: the hub mends only once that read has failed too.
  const retry = section(page).getByRole('button', { name: 'Thử lại' })
  await expect(retry).toBeEnabled()
  hub.fail = false
  await retry.click()
  await expect(section(page).getByRole('list', { name: 'Token đang dùng được' })).toContainText('Máy tính ở nhà')
})

test('signs out every other device after a confirmation', async ({ page }) => {
  await openSettings(page)
  let calls = 0
  let status = 500
  await page.route('**/api/devices/sign-out', (route) => {
    calls++
    return route.fulfill({ status, json: status === 200 ? { ok: true } : { error: { code: 'internal_error' } } })
  })
  const devices = page.getByRole('region', { name: 'Thiết bị khác' })
  const open = devices.getByRole('button', { name: 'Đăng xuất mọi thiết bị khác' })
  expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Đăng xuất mọi thiết bị khác?' })
  await expect(dialog).toContainText('Token API không bị ảnh hưởng')
  await expect(dialog).toContainText('kiểm tra và thu hồi link lạ ở mục Quyền truy cập')
  await dialog.getByRole('button', { name: 'Huỷ' }).click()
  expect(calls).toBe(0)

  await open.click()
  await dialog.getByRole('button', { name: 'Đăng xuất', exact: true }).click()
  // The hub failed while signing out: it may have happened, and asking again is safe.
  await expect(dialog.getByRole('alert')).toContainText(
    'không rõ các thiết bị khác đã bị đăng xuất chưa. Đăng xuất lại cũng an toàn.',
  )
  status = 200
  await dialog.getByRole('button', { name: 'Đăng xuất', exact: true }).click()
  await expect(devices.getByRole('status')).toContainText('Đã đăng xuất mọi thiết bị khác.')
  await expect(dialog).toBeHidden()
  expect(calls).toBe(2)
})

test('a token made while its answer was lost is named, so that it can be revoked', async ({ page }) => {
  const hub = await openSettings(page, [token(1, 'Máy tính ở nhà')])
  await section(page).getByRole('textbox', { name: 'Tên token' }).fill('Máy mới')
  await section(page).getByRole('checkbox', { name: 'Đăng và sửa trang' }).check()
  hub.loseNext = true
  await section(page).getByRole('button', { name: 'Tạo token' }).click()
  const warning = section(page).getByRole('alert').filter({ hasText: 'đã được tạo' })
  await expect(warning).toHaveText(
    'Token “Máy mới” đã được tạo nhưng chưa hiện ra vì mất kết nối hoặc hub gặp lỗi trước khi trả lời. Không ai có token đó: hãy thu hồi nó ở danh sách bên dưới rồi tạo token mới.',
  )
  await expect(page.getByText(SECRET)).toHaveCount(0)
  const active = section(page).getByRole('list', { name: 'Token đang dùng được' })
  await active.getByRole('button', { name: 'Thu hồi Máy mới' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Thu hồi', exact: true }).click()
  await expect(active.getByRole('listitem')).toHaveCount(1)
  await expect(warning).toHaveCount(0)
})

test('closing the revoke dialog while it runs keeps the change and sends it once', async ({ page }) => {
  const hub = await openSettings(page, [token(2, 'Máy tính ở nhà'), token(1, 'Máy cũ')])
  let release = () => {}
  hub.holdNext = new Promise((resolve) => {
    release = resolve
  })
  hub.loseNext = true
  const active = section(page).getByRole('list', { name: 'Token đang dùng được' })
  await active.getByRole('button', { name: 'Thu hồi Máy tính ở nhà' }).click()
  const dialog = page.getByRole('dialog', { name: 'Thu hồi token “Máy tính ở nhà”?' })
  await dialog.getByRole('button', { name: 'Thu hồi', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Đang thu hồi…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  const running = active.getByRole('button', { name: 'Đang thu hồi Máy tính ở nhà' })
  await expect(running).toBeFocused()
  await expect(running).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()

  // The answer is lost, but the list read again shows the token revoked: that is the outcome.
  release()
  await expect(active.getByRole('listitem')).toHaveCount(1)
  await expect(section(page).getByRole('status').filter({ hasText: 'Đã thu hồi' })).toHaveText(
    'Đã thu hồi Máy tính ở nhà.',
  )
  await expect(section(page).getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0)
  expect(hub.calls.map(([method, path]) => `${method} ${path}`)).toEqual(['DELETE /api/tokens/2'])
})

/** 320 px wide with the text twice as large (WCAG 1.4.4 and 1.4.10): nothing may scroll sideways. */
async function makeNarrow(page: Page): Promise<() => Promise<boolean>> {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  return () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
}

test('token rows fit 320 px with text twice as large', async ({ page }) => {
  await openSettings(page, [token(1, 'Máy tính ở nhà của chủ sở hữu'), token(2, 'Repo nội dung')])
  const fits = await makeNarrow(page)
  await expect(section(page).getByRole('list', { name: 'Token đang dùng được' })).toBeVisible()
  expect(await fits()).toBe(true)
})
