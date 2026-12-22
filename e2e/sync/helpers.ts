import { createHash, randomUUID } from 'node:crypto'
import { type APIRequestContext, type BrowserContext, expect, type Page } from '@playwright/test'
import type { SnapshotPayload, SyncEventDetail, SyncUploadMeta } from '../../apps/gate/src/sync-protocol.ts'
import { SYNC_E2E_ORIGIN, TEST_COOKIE, type TestRole } from './constants.ts'

export interface CapturedSnapshot {
  id: number
  /** The snapshot another device would restore. */
  latest: boolean
  /** `created_at` as stored by the gate. */
  createdAt: number
  meta: SyncUploadMeta
  payload: string
  chunkBytes: number[]
  checksumOk: boolean
  utf8Ok: boolean
}

export interface CapturedState {
  requests: { method: string; path: string; status: number; marker: boolean; meta?: SyncUploadMeta; bytes: number }[]
  snapshots: CapturedSnapshot[]
}

declare global {
  interface Window {
    __syncEvents: SyncEventDetail[]
  }
}

export const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

/** The sample app's own status line; the notice of sync.js has the same role, but no name. */
export const appStatus = (page: Page) => page.getByRole('status', { name: 'Trạng thái' })

/**
 * Makes `navigator.userActivation` follow trusted input only. Playwright runs every evaluate() and locator check as if
 * the user had asked for it, so without this a mere assertion would turn what the app writes into a user's change.
 */
export async function countRealInputOnly(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    let active = false
    for (const type of ['pointerdown', 'keydown']) {
      window.addEventListener(
        type,
        (event) => {
          active ||= event.isTrusted
        },
        true,
      )
    }
    Object.defineProperty(Navigator.prototype, 'userActivation', {
      get: () => ({ hasBeenActive: active, isActive: active }),
    })
  })
}

/** Records every docs-hub:sync event in window.__syncEvents, from before sync.js runs. */
export async function recordSyncEvents(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__syncEvents = []
    window.addEventListener('docs-hub:sync', (event) => {
      window.__syncEvents.push((event as CustomEvent<SyncEventDetail>).detail)
    })
  })
}

export async function setRole(context: BrowserContext, role: TestRole, testId: string): Promise<void> {
  await context.addCookies([{ name: TEST_COOKIE, value: `${role}.${testId}`, url: SYNC_E2E_ORIGIN }])
}

/** Opens the sample app with a fresh test id and waits until it is ready. Returns the test id. */
export async function openSampleApp(
  context: BrowserContext,
  page: Page,
  role: TestRole,
  testId: string = randomUUID(),
  path = '/',
): Promise<string> {
  await setRole(context, role, testId)
  await recordSyncEvents(page)
  await page.goto(`${SYNC_E2E_ORIGIN}${path}`)
  await expect(appStatus(page)).toHaveText('Sẵn sàng')
  return testId
}

/** Saves a note like a user: types it and presses the button. */
export async function saveNote(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Ghi chú' }).fill(text)
  await page.getByRole('button', { name: 'Lưu' }).click()
  await expect(appStatus(page)).toHaveText('Đã lưu')
}

export const note = (page: Page) => page.getByRole('textbox', { name: 'Ghi chú' })
/** What sync.js tells the user, next to the app's own status. */
export const notice = (page: Page) => page.getByRole('status').filter({ hasText: 'thiết bị' })

/** Hides the page, so the change is pushed at once, and waits for the gate's answer. */
export async function pushNow(page: Page): Promise<void> {
  const after = await eventCount(page)
  await hidePage(page)
  await waitForSyncEvent(page, { type: 'pushed', reason: 'hidden' }, after)
  await showPage(page)
}

/** Not before the page has pushed or restored what it found at start-up, or the change would travel with that. */
export async function edit(page: Page, text: string): Promise<void> {
  await waitForSyncEvent(page, { reason: 'start' })
  await saveNote(page, text)
  await pushNow(page)
}

export function syncEvents(page: Page): Promise<SyncEventDetail[]> {
  return page.evaluate(() => window.__syncEvents)
}

/** Waits for an event matching every given field, among events after index `after`; returns its index. */
export async function waitForSyncEvent(page: Page, match: Partial<SyncEventDetail>, after = 0): Promise<number> {
  const handle = await page.waitForFunction(
    ({ match, after }) => {
      const index = window.__syncEvents.findIndex(
        (event, i) =>
          i >= after &&
          Object.entries(match).every(([key, value]) => (event as Record<string, unknown>)[key] === value),
      )
      // An object, so that index 0 counts as found (waitForFunction waits for a truthy value).
      return index >= 0 ? { index } : false
    },
    { match, after },
  )
  return ((await handle.jsonValue()) as { index: number }).index
}

export async function eventCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__syncEvents.length)
}

/** Simulates the page being hidden (tab switch, app switch, screen off). */
export async function hidePage(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

export async function showPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

export async function captured(request: APIRequestContext, testId: string): Promise<CapturedState> {
  const response = await request.get(`${SYNC_E2E_ORIGIN}/__test/state/${testId}`)
  expect(response.ok()).toBe(true)
  return (await response.json()) as CapturedState
}

export function snapshotPosts(state: CapturedState): CapturedState['requests'] {
  return state.requests.filter((r) => r.method === 'POST')
}

/**
 * Checks for `ms` that the test double never receives more snapshot POSTs than `expected`, so a negative check
 * cannot pass only because an asynchronous upload had not arrived yet.
 */
export async function expectNoNewPosts(
  request: APIRequestContext,
  testId: string,
  expected: number,
  ms = 1_500,
): Promise<void> {
  const end = Date.now() + ms
  do {
    expect(snapshotPosts(await captured(request, testId))).toHaveLength(expected)
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < end)
}

export function parsePayload(snapshot: CapturedSnapshot): SnapshotPayload {
  return JSON.parse(snapshot.payload) as SnapshotPayload
}
