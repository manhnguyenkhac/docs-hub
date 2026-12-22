// The access gate in a real browser, under `wrangler pages dev` (e2e/gate/server.ts), docs/ARCHITECTURE.md §4.5.
import { randomInt } from 'node:crypto'
import { type Browser, devices, expect, type Page, test } from '@playwright/test'
import {
  type SnapshotPayload,
  SYNC_MARKER_HEADER,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
  type SyncStateResponse,
} from '../apps/gate/src/sync-protocol.ts'
import { sha256Hex } from '../packages/shared/src/gate.ts'
import { GATE_HUB_URL, GATE_PAGES, GATE_PASSWORD, GATE_TOKENS } from './gate/constants.ts'
import { grantUrl } from './gate/helpers.ts'
import {
  appStatus,
  edit,
  hidePage,
  note,
  notice,
  recordSyncEvents,
  saveNote,
  showPage,
  syncEvents,
  waitForSyncEvent,
} from './sync/helpers.ts'

const APP_TITLE = 'Sổ ghi chú mẫu'

const expectApp = (page: Page) => expect(page.getByRole('heading', { name: APP_TITLE })).toBeVisible()

/** Attempt limits count per address, and every test here comes from the same one. */
const useOwnAddress = (page: Page) =>
  page.context().setExtraHTTPHeaders({ 'CF-Connecting-IP': `198.18.${randomInt(256)}.${randomInt(256)}` })

async function expectFitsPhone(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

test.describe('private page', () => {
  const { slug, origin } = GATE_PAGES.private

  test('sends a visitor to the hub and shows nothing of the page', async ({ request }) => {
    const opened = await request.get(`${origin}/ghi-chu`, { headers: { Accept: 'text/html' }, maxRedirects: 0 })
    expect(opened.status()).toBe(302)
    expect(opened.headers().location).toBe(`${GATE_HUB_URL}/go/${slug}?to=%2Fghi-chu`)
    const script = await request.get(`${origin}/app.js`, { maxRedirects: 0 })
    expect(script.status()).toBe(401)
    expect(await script.text()).not.toContain('localStorage')
  })

  test('opens for the owner with a grant, and its localStorage works', async ({ page }) => {
    await page.goto(await grantUrl(GATE_PAGES.private, Date.now()))
    await expect(page).toHaveURL(`${origin}/`)
    await expectApp(page)
    await page.getByLabel('Ghi chú').fill('việc cần làm')
    await page.getByLabel('Ghi chú').press('Tab')
    await page.reload()
    await expect(page.getByText('Đã lưu: việc cần làm')).toBeVisible()

    const response = await page.goto(`${origin}/`)
    expect(response?.headers()['cache-control']).toBe('private, no-store')
    expect(response?.headers()['access-control-allow-origin']).toBeUndefined()
    // HttpOnly: the page's own scripts cannot read the session.
    expect(await page.evaluate(() => document.cookie)).toBe('')
  })

  test('refuses a grant the second time, with a way back to the hub', async ({ browser }) => {
    const url = await grantUrl(GATE_PAGES.private, Date.now())
    const owner = await (await browser.newContext()).newPage()
    await owner.goto(url)
    await expectApp(owner)
    const other = await (await browser.newContext()).newPage()
    const response = await other.goto(url)
    expect(response?.status()).toBe(403)
    await expect(other.getByRole('link', { name: 'Mở lại từ hub' })).toHaveAttribute(
      'href',
      `${GATE_HUB_URL}/go/${slug}?to=%2F`,
    )
    expect(await other.context().cookies()).toEqual([])
    await owner.context().close()
    await other.context().close()
  })

  test('refuses a grant that is older than 60 seconds', async ({ page }) => {
    const response = await page.goto(await grantUrl(GATE_PAGES.private, Date.now() - 61_000))
    expect(response?.status()).toBe(403)
    await expect(page.getByRole('heading', { name: 'Chưa mở được trang' })).toBeVisible()
  })
})

test.describe('password page', () => {
  const { origin } = GATE_PAGES.password

  test('opens with the right password after a wrong one', async ({ page }) => {
    await useOwnAddress(page)
    const form = await page.goto(`${origin}/`)
    expect(form?.status()).toBe(401)
    await expect(page).toHaveTitle('Nhập mật khẩu để mở trang')
    await expectFitsPhone(page)
    const field = page.getByLabel('Mật khẩu')
    const button = page.getByRole('button', { name: 'Mở trang' })
    for (const control of [field, button]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }

    await field.fill('sai-mat-khau')
    await button.click()
    await expect(page.getByRole('alert')).toHaveText('Mật khẩu không đúng. Bạn kiểm tra rồi nhập lại nhé.')
    await expect(field).toBeFocused()

    // The address is now the one the form was sent to. Opened again, it shows the page's fresh form.
    await expect(page).toHaveURL(`${origin}/__hub/login`)
    await page.goto(page.url())
    await expect(page).toHaveURL(`${origin}/`)
    await expect(page.getByRole('alert')).toHaveCount(0)

    await field.fill(GATE_PASSWORD)
    await field.press('Enter')
    await expect(page).toHaveURL(`${origin}/`)
    await expectApp(page)
    await page.reload()
    await expectApp(page)
  })

  test('stops taking passwords after 5 wrong ones', async ({ page }) => {
    await useOwnAddress(page)
    await page.goto(`${origin}/`)
    for (let attempt = 1; attempt <= 6; attempt++) {
      await page.getByLabel('Mật khẩu').fill(`sai-lan-${attempt}`)
      await page.getByRole('button', { name: 'Mở trang' }).click()
      if (attempt < 6) await expect(page.getByRole('alert')).toContainText('Mật khẩu không đúng')
    }
    await expect(page.getByRole('heading', { name: 'Nhập sai quá nhiều lần' })).toBeVisible()
    await expect(page.getByRole('alert')).toContainText(/thử lại sau 1[45] phút/)
    await expectFitsPhone(page)
  })
})

test.describe('link page', () => {
  const { origin } = GATE_PAGES.link

  test('opens with a share link, which then leaves the address bar', async ({ page }) => {
    await page.goto(`${origin}/?k=${GATE_TOKENS.active}&xem=1`)
    await expect(page).toHaveURL(`${origin}/?xem=1`)
    await expectApp(page)
    await page.goto(`${origin}/`)
    await expectApp(page)
  })

  for (const state of ['revoked', 'expired'] as const) {
    test(`refuses a link that is ${state}`, async ({ page }) => {
      const response = await page.goto(`${origin}/?k=${GATE_TOKENS[state]}`)
      expect(response?.status()).toBe(403)
      await expect(page.getByRole('heading', { name: 'Không mở được trang' })).toBeVisible()
      await expect(page.getByText(APP_TITLE)).toHaveCount(0)
      expect(await page.context().cookies()).toEqual([])
    })
  }

  test('refuses a visitor without a link', async ({ page }) => {
    expect((await page.goto(`${origin}/`))?.status()).toBe(403)
    await expectFitsPhone(page)
  })
})

test.describe('page with data sync', () => {
  const { slug, origin } = GATE_PAGES.sync

  // One page, one database: the tests follow each other, and later ones find the snapshots of the earlier ones.
  test.describe.configure({ mode: 'serial' })

  // Both projects would write to the one page, and nothing here depends on the viewport.
  test.skip(({ viewport }) => viewport?.width !== devices['Pixel 7'].viewport.width, 'one project is enough')

  test('keeps what sync.js uploads, for the owner to list and download', async ({ page, playwright }) => {
    await recordSyncEvents(page)
    await page.goto(await grantUrl(GATE_PAGES.sync, Date.now()))
    await expect(page.getByRole('status')).toHaveText('Sẵn sàng')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })

    await page.getByLabel('Ghi chú').fill('Việc cần làm: gọi điện “lần 2”')
    await page.getByRole('button', { name: 'Lưu' }).click()
    await expect(page.getByRole('status')).toHaveText('Đã lưu')
    await hidePage(page)
    const index = await waitForSyncEvent(page, { type: 'pushed', reason: 'hidden' })
    const { id } = (await syncEvents(page))[index] as { id: number }

    const { state, chunks } = await page.evaluate(
      async ([statePath, snapshotPath, marker]) => {
        const headers = { [marker]: '1' }
        const state = (await (await fetch(statePath, { headers })).json()) as SyncStateResponse
        const { id = 0, chunks: count = 0 } = state.latest ?? {}
        const chunks: string[] = []
        for (let idx = 0; idx < count; idx++) {
          chunks.push(await (await fetch(`${snapshotPath}?id=${id}&idx=${idx}`, { headers })).text())
        }
        return { state, chunks }
      },
      [SYNC_STATE_PATH, SYNC_SNAPSHOT_PATH, SYNC_MARKER_HEADER] as const,
    )
    expect(state).toMatchObject({ enabled: true, slug, hubUrl: GATE_HUB_URL, latest: { id } })
    expect(state.history.length).toBeGreaterThan(1)
    const payload = chunks.join('')
    expect(await sha256Hex(payload)).toBe(state.latest?.checksum)
    const { localStorage } = JSON.parse(payload) as SnapshotPayload
    expect(Object.fromEntries(localStorage)['sample:note']).toBe('Việc cần làm: gọi điện “lần 2”')

    const stranger = await playwright.request.newContext({ extraHTTPHeaders: { [SYNC_MARKER_HEADER]: '1' } })
    for (const path of [SYNC_STATE_PATH, `${SYNC_SNAPSHOT_PATH}?id=${id}&idx=0`]) {
      const refused = await stranger.get(`${origin}${path}`)
      expect(refused.status()).toBe(401)
      expect(await refused.text()).not.toContain('sample:note')
    }
    await stranger.dispose()
  })

  /** Another device of the owner, with the page open. */
  async function openDevice(browser: Browser): Promise<Page> {
    const context = await browser.newContext()
    const page = await context.newPage()
    await recordSyncEvents(page)
    await page.goto(await grantUrl(GATE_PAGES.sync, Date.now()))
    return page
  }

  /** The note in every snapshot the gate keeps, the latest first. */
  const notesInHistory = (page: Page) =>
    page.evaluate(
      async ([statePath, snapshotPath, marker]) => {
        const headers = { [marker]: '1' }
        const { history } = (await (await fetch(statePath, { headers })).json()) as SyncStateResponse
        return Promise.all(
          history.map(async ({ id }) => {
            const payload = (await (
              await fetch(`${snapshotPath}?id=${id}&idx=0`, { headers })
            ).json()) as SnapshotPayload
            return payload.localStorage.find(([key]) => key === 'sample:note')?.[1]
          }),
        )
      },
      [SYNC_STATE_PATH, SYNC_SNAPSHOT_PATH, SYNC_MARKER_HEADER] as const,
    )

  test('two devices: data moves from one to the other, the newer change wins, the other one is kept', async ({
    browser,
  }) => {
    const expectSoon = expect.configure({ timeout: 20_000 })
    const a = await openDevice(browser)
    await edit(a, 'Nhập trên máy A')
    const b = await openDevice(browser)
    await expectSoon(note(b)).toHaveValue('Nhập trên máy A')
    await waitForSyncEvent(b, { type: 'restored', ok: true, conflict: false })
    await waitForSyncEvent(b, { type: 'unchanged', reason: 'start' })

    // Both pages are open on the same data. A changes it first, B later: B's version is used.
    await edit(a, 'A sửa trước')
    await edit(b, 'B sửa sau')
    await expectSoon(notice(b)).toContainText('Trang dùng bản mới hơn của máy này')
    await a.goto(origin)
    await expectSoon(note(a)).toHaveValue('B sửa sau')
    await expectSoon(notice(a)).toContainText('Trang dùng bản mới hơn của thiết bị khác')
    const link = notice(a).getByRole('link', { name: 'Xem trên hub' })
    await expect(link).toHaveAttribute('href', `${GATE_HUB_URL}/pages/${slug}`)
    expect((await notesInHistory(a)).slice(0, 2)).toEqual(['B sửa sau', 'A sửa trước'])

    // B changes the data without a connection, A later: A's version is used, B's reaches the history first.
    const syncRequests = '**/__hub/sync/**'
    await b.context().route(syncRequests, (route) => route.abort())
    await b.goto(origin)
    await expectSoon(appStatus(b)).toHaveText('Sẵn sàng')
    await saveNote(b, 'B sửa khi mất mạng')
    await hidePage(b)
    await showPage(b)
    await edit(a, 'A sửa sau cùng')
    await b.context().unroute(syncRequests)
    await b.goto(origin)
    await expectSoon(note(b)).toHaveValue('A sửa sau cùng')
    await expectSoon(notice(b)).toContainText('bản của máy này được giữ trong lịch sử')
    const kept = await notesInHistory(b)
    expect(kept[0]).toBe('A sửa sau cùng')
    expect(kept).toContain('B sửa khi mất mạng')
    for (const page of [a, b]) await page.context().close()
  })
})
