// Two devices of the owner (two browser contexts) sharing app data through sync.js and the gate test double
// (e2e/sync/server.ts): restore, conflicts and what can go wrong in between. docs/ARCHITECTURE.md §4.6.
import { randomUUID } from 'node:crypto'
import { type APIRequestContext, type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { SYNC_SNAPSHOT_PATH, SYNC_STATE_PATH, type SyncStateResponse } from '../apps/gate/src/sync-protocol.ts'
import { E2E_HUB_URL, E2E_SLUG, SYNC_E2E_ORIGIN } from './sync/constants.ts'
import {
  appStatus,
  type CapturedSnapshot,
  captured,
  edit,
  expectNoNewPosts,
  hidePage,
  inHub,
  note,
  notice,
  openSampleApp,
  parsePayload,
  pushNow,
  saveNote,
  setRole,
  showPage,
  snapshotPosts,
  syncEvents,
  toNextDevice,
  waitForSyncEvent,
} from './sync/helpers.ts'

const LOADS = 'e2e:loads'
/** localStorage key that marks a restore as unfinished (RESTORE_FLAG). */
const FLAG = '__docs_hub_sync'
/** sessionStorage key: while it is there, the flag is gone whenever the page loads. */
const NO_FLAG = 'e2e:no-flag'
const resetNotice = (page: Page) => page.getByRole('status').filter({ hasText: 'đặt lại trên hub' })
const OLD = 'Bản cũ trên máy B'
const NEW = 'Bản mới từ máy A'
const SYNC_REQUESTS = '**/__hub/sync/**'

interface Device {
  context: BrowserContext
  page: Page
}

const contexts: BrowserContext[] = []

/** A device that never opened the page; contexts are closed after each test. */
async function newDevice(browser: Browser): Promise<Device> {
  const context = await browser.newContext()
  contexts.push(context)
  const page = await context.newPage()
  // sessionStorage survives reloads of the same tab and is not synced.
  await page.addInitScript((key) => {
    sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1))
  }, LOADS)
  return { context, page }
}

// A restore loads the page three times, and the machine may be busy.
test.use({ actionTimeout: 20_000 })
const expectSoon = expect.configure({ timeout: 20_000 })

const loads = (page: Page) => page.evaluate((key) => Number(sessionStorage.getItem(key)), LOADS)

/** Its empty frame is there before its text: the only status left must be the app's own. */
const expectNoNotice = (page: Page) => expect(page.getByRole('status')).toHaveCount(1)

/** Opens the app again in the same tab. */
async function reopen(page: Page, path = '/'): Promise<void> {
  await page.goto(`${SYNC_E2E_ORIGIN}${path}`)
}

const noteOf = (snapshot: CapturedSnapshot) =>
  parsePayload(snapshot).localStorage.find(([key]) => key === 'sample:note')?.[1]

/** Two devices with the same data: `text` was entered on A and restored on B. */
async function twoDevices(browser: Browser, text = 'Dữ liệu chung') {
  const testId = randomUUID()
  const a = await newDevice(browser)
  const b = await newDevice(browser)
  await openSampleApp(a.context, a.page, 'owner', testId)
  await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
  await edit(a.page, text)
  await openSampleApp(b.context, b.page, 'owner', testId)
  await expectSoon(note(b.page)).toHaveValue(text)
  await waitForSyncEvent(b.page, { type: 'restored', ok: true })
  await waitForSyncEvent(b.page, { type: 'unchanged', reason: 'start' })
  return { a, b, testId }
}

/** Something empties localStorage before sync.js can see the flag of a restore, whenever the page loads. */
async function loseFlag({ context, page }: Device): Promise<void> {
  await context.addInitScript(
    ([flag, key]) => {
      if (sessionStorage.getItem(key)) localStorage.removeItem(flag)
    },
    [FLAG, NO_FLAG] as const,
  )
  await page.evaluate((key) => sessionStorage.setItem(key, '1'), NO_FLAG)
}

const cutOff = ({ context }: Device) => context.route(SYNC_REQUESTS, (route) => route.abort())
const reconnect = ({ context }: Device) => context.unroute(SYNC_REQUESTS)

/** Edits while the gate cannot be reached, so the change stays on the device; the gate is back afterwards. */
async function editWithoutGate(device: Device, text: string): Promise<void> {
  await cutOff(device)
  await reopen(device.page)
  await expectSoon(appStatus(device.page)).toHaveText('Sẵn sàng')
  await saveNote(device.page, text)
  // Hiding the page saves the time of the change.
  await hidePage(device.page)
  await showPage(device.page)
  await reconnect(device)
  await toNextDevice()
}

/** Every key and database of the device that the tests look at, read with plain browser APIs. */
async function storedOn(page: Page) {
  return page.evaluate(async () => {
    const result = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const databases: Record<string, { version: number; stores: Record<string, string[]> }> = {}
    for (const { name = '', version = 0 } of await indexedDB.databases()) {
      if (name === '__docs_hub_sync') continue
      const db = await result(indexedDB.open(name))
      const stores: Record<string, string[]> = {}
      for (const store of Array.from(db.objectStoreNames)) {
        stores[store] = (await result(db.transaction(store).objectStore(store).getAllKeys())).map(String)
      }
      db.close()
      databases[name] = { version, stores }
    }
    return { localStorage: { ...localStorage } as Record<string, string>, databases }
  })
}

/** Creates the database when needed and adds one record, with plain browser APIs. */
async function putRecord(page: Page, name: string, version: number, value: string): Promise<void> {
  await page.evaluate(
    async ({ name, version, value }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, version)
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('items')) request.result.createObjectStore('items')
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('items', 'readwrite')
        tx.objectStore('items').put(value, value)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      db.close()
    },
    { name, version, value },
  )
}

/** A tab of the same origin, without sync.js, that keeps a database open and never lets go of it. */
async function holdDatabase(device: Device, name: string): Promise<Page> {
  const holder = await device.context.newPage()
  await holder.goto(`${SYNC_E2E_ORIGIN}/__test/blank`)
  await holder.evaluate(
    (name) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          Object.assign(window, { held: request.result })
          resolve()
        }
      }),
    name,
  )
  return holder
}

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close()
})

test.describe('restore on another device', () => {
  test('data entered on A appears on B with its types, and B goes on from there', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser, NEW)
    await expectNoNotice(b.page)
    // The first load, one that only writes the data, and the app again.
    expect(await loads(b.page)).toBe(3)

    const types = await b.page.evaluate(async () => {
      const result = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
      const db = await result(indexedDB.open('sample-app'))
      const get = (store: string, key: IDBValidKey) => result(db.transaction(store).objectStore(store).get(key))
      const photo = await get('files', 'photo')
      const saved = await get('files', 'note')
      const day = await get('byDate', new Date(Date.UTC(2026, 0, 1)))
      const indexes = Array.from(db.transaction('files').objectStore('files').indexNames)
      const { version } = db
      db.close()
      return {
        blob: [photo.blob instanceof Blob, photo.blob.type, ...new Uint8Array(await photo.blob.arrayBuffer())],
        savedAt: photo.savedAt instanceof Date && photo.savedAt.getTime(),
        bytes: photo.bytes instanceof Uint8Array && Array.from(photo.bytes),
        tags: photo.tags instanceof Set && Array.from(photo.tags),
        size: photo.size instanceof Map && Array.from(photo.size),
        note: await saved.blob.text(),
        day,
        indexes,
        version,
      }
    })
    expect(types).toEqual({
      blob: [true, 'image/png', 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      savedAt: Date.UTC(2026, 11, 7, 1, 2, 3, 456),
      bytes: [0, 1, 127, 128, 255],
      tags: ['ảnh', 'mẫu'],
      size: [
        ['w', 1],
        ['h', 1],
      ],
      note: NEW,
      day: 'Ngày đầu năm',
      indexes: ['bySavedAt'],
      version: 2,
    })

    // Capturing works again: B's change reaches A.
    await edit(b.page, 'B sửa tiếp')
    const { snapshots } = await captured(request, testId)
    const last = snapshots.find((s) => s.latest) as CapturedSnapshot
    expect([noteOf(last), last.meta.baseVersion]).toEqual(['B sửa tiếp', snapshots.at(-2)?.id])
    await reopen(a.page)
    await expectSoon(note(a.page)).toHaveValue('B sửa tiếp')
    await waitForSyncEvent(a.page, { type: 'restored', ok: true, conflict: false })
    await expectNoNotice(a.page)
  })

  test('a snapshot of several chunks arrives whole, wherever its characters were cut', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser)
    // 'ạ' takes 3 bytes, and the numbers shift it against the chunk limit.
    const text = await a.page.evaluate(() => {
      const text = Array.from({ length: 120_000 }, (_, i) => `ạ${i}`).join('')
      localStorage.setItem('sample:long', text)
      return text
    })
    await edit(a.page, NEW)
    const last = (await captured(request, testId)).snapshots.at(-1) as CapturedSnapshot
    expect(last.meta.count).toBe(4)
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    expect((await b.page.evaluate(() => localStorage.getItem('sample:long'))) === text).toBe(true)
  })

  test('replaces everything else on the device, but never excluded storage', async ({ browser, request }) => {
    const testId = randomUUID()
    const a = await newDevice(browser)
    const b = await newDevice(browser)
    // B has its own data: keys and databases that A lacks, and excluded ones (by default and by the page's list).
    await openSampleApp(b.context, b.page, 'viewer', testId, '/?exclude=1')
    await saveNote(b.page, OLD)
    await b.page.evaluate(() => {
      localStorage.setItem('only-on-b', 'x')
      localStorage.setItem('sb-project-auth-token', 'phiên của B')
      localStorage.setItem('sample:settings', 'cài đặt riêng của B')
    })
    for (const name of ['b-only-db', 'firebaseLocalStorageDb', 'sample-cache'])
      await putRecord(b.page, name, 1, 'của B')

    // A's page has no list, so A's snapshot contains storage that B's page excludes.
    await openSampleApp(a.context, a.page, 'owner', testId)
    await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
    await a.page.evaluate(() => localStorage.setItem('only-on-a', 'y'))
    await putRecord(a.page, 'sample-cache', 1, 'của A')
    await putRecord(a.page, 'a-only-db', 3, 'của A')
    await edit(a.page, NEW)

    await setRole(b.context, 'owner', testId)
    await reopen(b.page, '/?exclude=1')
    await expectSoon(note(b.page)).toHaveValue(NEW)
    const stored = await storedOn(b.page)
    expect(stored.localStorage).toEqual({
      'sample:init': '1',
      'sample:note': NEW,
      'only-on-a': 'y',
      'sb-project-auth-token': 'phiên của B',
      'sample:settings': 'cài đặt riêng của B',
    })
    expect(Object.keys(stored.databases).sort()).toEqual([
      'a-only-db',
      'firebaseLocalStorageDb',
      'sample-app',
      'sample-cache',
    ])
    expect(stored.databases['a-only-db']).toEqual({ version: 3, stores: { items: ['của A'] } })
    expect(stored.databases['sample-cache']?.stores.items).toEqual(['của B'])
    expect(stored.databases.firebaseLocalStorageDb?.stores.items).toEqual(['của B'])

    // B never synced before, so nobody knows how old its data was: it is in the history, and the user is told.
    await expectSoon(notice(b.page)).toBeVisible()
    const kept = (await captured(request, testId)).snapshots.find((s) => s.meta.reason === 'archive')
    expect(kept && [kept.latest, noteOf(kept)]).toEqual([false, OLD])
  })

  test('an app that rewrites data at start-up and saves old data while leaving neither undoes it nor loops', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser)
    await edit(a.page, NEW)
    const before = await loads(b.page)
    await reopen(b.page, '/?restless=1')
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'restored', ok: true })
    await waitForSyncEvent(b.page, { type: 'pushed', reason: 'start' })
    expect(await loads(b.page)).toBe(before + 3)
    await expectNoNotice(b.page)
    // What it rewrote is pushed, but not as a change by the user: a real one made meanwhile would still win.
    const { snapshots } = await captured(request, testId)
    const rewritten = snapshots.find((s) => s.latest)
    const fromA = snapshots.find((s) => s.id === rewritten?.meta.baseVersion)
    expect([fromA, rewritten].map((s) => s && noteOf(s))).toEqual([NEW, NEW])
    expect(rewritten?.meta.deviceId).not.toBe(fromA?.meta.deviceId)
    expect(rewritten?.createdAt).toBe((fromA?.createdAt ?? 0) + 1)
  })

  test('never reloads again, even when the gate keeps announcing newer data', async ({ browser }) => {
    const { a, b } = await twoDevices(browser)
    await edit(a.page, NEW)
    let announcements = 0
    await b.context.route(`**${SYNC_STATE_PATH}*`, async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as SyncStateResponse
      // The first answer is real; every later one claims that A has pushed once more.
      const latest = body.latest && { ...body.latest }
      if (latest && announcements++ > 0) Object.assign(latest, { id: latest.id + 1_000_000, checksum: 'khác' })
      await route.fulfill({ response, json: { ...body, latest } })
    })
    const before = await loads(b.page)
    await reopen(b.page, '/?restless=1')
    await waitForSyncEvent(b.page, { type: 'needs-restore' })
    await expectSoon(note(b.page)).toHaveValue(NEW)
    expect(announcements).toBe(2)
    expect((await syncEvents(b.page)).map((e) => e.type)).not.toContain('restoring')
    expect(await loads(b.page)).toBe(before + 3)
  })

  test('the old page cannot be used any more once it is being replaced', async ({ browser }) => {
    const { a, b } = await twoDevices(browser)
    await edit(a.page, NEW)
    // The first load works; the reload that writes the data takes a while to arrive. Playwright waits for a navigation
    // that has begun, so the old page itself records what a user would meet.
    let documents = 0
    await b.context.route(`${SYNC_E2E_ORIGIN}/`, async (route) => {
      if (++documents === 2) await new Promise((resolve) => setTimeout(resolve, 1_500))
      await route.continue()
    })
    await b.page.addInitScript((flag) => {
      const seen: string[] = []
      setInterval(() => {
        const field = document.getElementById('note')
        if (!field || localStorage.getItem(flag) === null) return
        const { x, y, width, height } = field.getBoundingClientRect()
        const hit = document.elementFromPoint(x + width / 2, y + height / 2)
        const screen = document.documentElement.lastElementChild?.shadowRoot?.textContent
        seen.push(`${hit === field ? 'usable' : 'inert'}: ${screen}`)
        sessionStorage.setItem('e2e:seen', JSON.stringify(seen))
      }, 50)
    }, FLAG)
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    expect(documents).toBe(3)
    const seen = await b.page.evaluate(() => JSON.parse(sessionStorage.getItem('e2e:seen') ?? '[]') as string[])
    expect(seen.length).toBeGreaterThan(5)
    expect([...new Set(seen)]).toEqual(['inert: Đang lấy dữ liệu mới từ thiết bị khác…'])
  })

  test('tries a few times and then runs the app, when something keeps removing the mark of a restore', async ({
    browser,
  }) => {
    const { a, b } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    const before = await loads(b.page)
    await loseFlag(b)
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('Chưa lấy được dữ liệu mới hơn')
    await expect(note(b.page)).toHaveValue(OLD)
    expect(await loads(b.page)).toBe(before + 4)
    await b.page.evaluate((key) => sessionStorage.removeItem(key), NO_FLAG)
    await notice(b.page).getByRole('button', { name: 'Tải lại trang' }).click()
    await expectSoon(note(b.page)).toHaveValue(NEW)
  })

  test('an app that deletes every database when it starts does not make the page reload for ever', async ({
    browser,
  }) => {
    const { a, b } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    const before = await loads(b.page)
    await reopen(b.page, '/?wipe=1')
    // The text is in localStorage; what the app deletes is its own business.
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'enabled' })
    await b.page.waitForTimeout(2_000)
    expect(await loads(b.page)).toBe(before + 3)
  })

  test('another open tab of the page follows the restore', async ({ browser }) => {
    const { a, b } = await twoDevices(browser)
    await edit(a.page, NEW)
    const second = await b.context.newPage()
    await reopen(second)
    await expectSoon(note(second)).toHaveValue(NEW)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    // The old tab is a full member again.
    await waitForSyncEvent(b.page, { type: 'enabled' })
    await edit(b.page, 'Sửa ở tab cũ')
    await reopen(a.page)
    await expectSoon(note(a.page)).toHaveValue('Sửa ở tab cũ')
  })

  test('a database whose structure differs is created again', async ({ browser }) => {
    const { a, b } = await twoDevices(browser)
    await putRecord(a.page, 'extra', 4, 'của A')
    await edit(a.page, NEW)
    await putRecord(b.page, 'extra', 9, 'của B')
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    expect((await storedOn(b.page)).databases.extra).toEqual({ version: 4, stores: { items: ['của A'] } })
  })
})

test('data from before the page had sync beats what the app creates on a new device that syncs first', async ({
  browser,
  request,
}) => {
  const testId = randomUUID()
  const laptop = await newDevice(browser)
  await openSampleApp(laptop.context, laptop.page, 'owner', testId)
  await waitForSyncEvent(laptop.page, { type: 'pushed', reason: 'start' })

  const phone = await newDevice(browser)
  await phone.page.addInitScript(() => {
    if (localStorage.length > 0) return
    localStorage.setItem('sample:init', '1')
    localStorage.setItem('sample:note', 'Ghi từ trước khi có đồng bộ')
  })
  await openSampleApp(phone.context, phone.page, 'owner', testId)
  await waitForSyncEvent(phone.page, { type: 'pushed', reason: 'start' })
  await expect(note(phone.page)).toHaveValue('Ghi từ trước khi có đồng bộ')
  await expectNoNotice(phone.page)
  const { snapshots } = await captured(request, testId)
  expect(snapshots.map((s) => [noteOf(s), s.latest])).toEqual([
    ['Xin chào, đồng bộ!', false],
    ['Ghi từ trước khi có đồng bộ', true],
  ])
  await reopen(laptop.page)
  await expectSoon(note(laptop.page)).toHaveValue('Ghi từ trước khi có đồng bộ')
  await waitForSyncEvent(laptop.page, { type: 'restored', ok: true, conflict: false })
  await expectNoNotice(laptop.page)
})

test.describe('both devices changed the data', () => {
  test('the newer change wins, with a notice on both; the losing version stays in the history', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser)
    // Both pages are open on the same data; A changes it first, B a little later.
    await edit(a.page, 'A sửa trước')
    await edit(b.page, 'B sửa sau')
    await expectSoon(notice(b.page)).toContainText('Trang dùng bản mới hơn của máy này')

    await reopen(a.page)
    await expectSoon(note(a.page)).toHaveValue('B sửa sau')
    await expectSoon(notice(a.page)).toContainText('Trang dùng bản mới hơn của thiết bị khác')
    const { snapshots } = await captured(request, testId)
    expect(snapshots.filter((s) => s.latest).map(noteOf)).toEqual(['B sửa sau'])
    expect(snapshots.map(noteOf)).toContain('A sửa trước')
  })

  test('an older change that never reached the gate is kept in the history before it is replaced', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser)
    await editWithoutGate(b, 'B sửa khi mất mạng')
    await edit(a.page, 'A sửa sau')
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue('A sửa sau')
    await expectSoon(notice(b.page)).toContainText('bản của máy này được giữ trong lịch sử')
    const kept = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === 'B sửa khi mất mạng')
    expect(kept && [kept.latest, kept.meta.reason]).toEqual([false, 'archive'])
  })

  test('a newer change that never reached the gate wins as soon as the page opens', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser)
    await edit(a.page, 'A sửa trước')
    await editWithoutGate(b, 'B sửa sau khi mất mạng')
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('Trang dùng bản mới hơn của máy này')
    await expectSoon(note(b.page)).toHaveValue('B sửa sau khi mất mạng')
    const { snapshots } = await captured(request, testId)
    expect(snapshots.filter((s) => s.latest).map(noteOf)).toEqual(['B sửa sau khi mất mạng'])
    expect(snapshots.map(noteOf)).toContain('A sửa trước')
  })

  test('a tab left open learns of the other device’s change when it is shown, and what its app saves is not sent', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser)
    await hidePage(b.page)
    await edit(a.page, NEW)
    await showPage(b.page)
    await expectSoon(notice(b.page)).toContainText('Thiết bị khác có dữ liệu mới hơn')
    const posts = snapshotPosts(await captured(request, testId)).length
    await b.page.evaluate(() => localStorage.setItem('sample:last-seen', 'app tự ghi'))
    await hidePage(b.page)
    await expectNoNewPosts(request, testId, posts)
    await showPage(b.page)
    await notice(b.page).getByRole('button', { name: 'Tải lại trang' }).click()
    await expectSoon(note(b.page)).toHaveValue(NEW)
  })

  test('nothing is replaced when the losing version cannot be saved first', async ({ browser }) => {
    const { a, b } = await twoDevices(browser)
    await editWithoutGate(b, OLD)
    await edit(a.page, NEW)
    const upload = `**${SYNC_SNAPSHOT_PATH}`
    await b.context.route(upload, (route) => route.fulfill({ status: 503 }))
    const before = await loads(b.page)
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('Chưa lấy được dữ liệu mới hơn')
    await expectSoon(note(b.page)).toHaveValue(OLD)
    expect(await loads(b.page)).toBe(before + 1)
    // The next visit succeeds.
    await b.context.unroute(upload)
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
  })

  test('the notice fits a 390 px screen, survives the page CSS, links to the hub and can be closed', async ({
    browser,
  }) => {
    const { a, b } = await twoDevices(browser)
    await b.page.setViewportSize({ width: 390, height: 844 })
    await edit(a.page, 'A sửa trước')
    await edit(b.page, 'B sửa sau')
    await b.page.addStyleTag({ content: 'div, p, a, button { display: none !important; color: red !important }' })
    const shown = notice(b.page)
    await expect(shown).toBeVisible()
    const box = await shown.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844).toBe(true)
    const link = shown.getByRole('link', { name: 'Xem trên hub' })
    const close = shown.getByRole('button', { name: 'Đóng' })
    await expect(link).toHaveAttribute('href', `${E2E_HUB_URL}/pages/${E2E_SLUG}`)
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    for (const target of [link, close]) expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await close.click()
    await expect(shown).toHaveCount(0)
  })
})

test.describe('the browser deletes everything the page has stored', () => {
  test('the data comes back, and what the app creates meanwhile does not replace it', async ({ browser, request }) => {
    const { b, testId } = await twoDevices(browser, NEW)
    await b.page.goto(`${SYNC_E2E_ORIGIN}/__test/blank`)
    await b.page.evaluate(async () => {
      localStorage.clear()
      for (const { name = '' } of await indexedDB.databases()) {
        await new Promise((resolve) => {
          indexedDB.deleteDatabase(name).onsuccess = resolve
        })
      }
    })
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'unchanged', reason: 'start' })
    await expectNoNotice(b.page)
    expect((await captured(request, testId)).snapshots.filter((s) => s.latest).map(noteOf)).toEqual([NEW])
  })
})

test.describe('decisions made in the hub', () => {
  test('an older snapshot made the latest again reaches the devices without a notice', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'restored', ok: true })
    const older = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === OLD)
    await inHub(request, testId, 'promote', older?.id)
    for (const { page } of [a, b]) {
      await reopen(page)
      await expectSoon(note(page)).toHaveValue(OLD)
      await waitForSyncEvent(page, { type: 'restored', ok: true, conflict: false })
      await expectNoNotice(page)
    }
    // And it is a base like any other.
    await edit(b.page, 'Sửa tiếp bản cũ')
    await reopen(a.page)
    await expectSoon(note(a.page)).toHaveValue('Sửa tiếp bản cũ')
  })

  test('the device that sent both copies gets the older one back, unless it changed something later', async ({
    browser,
    request,
  }) => {
    const testId = randomUUID()
    const a = await newDevice(browser)
    await openSampleApp(a.context, a.page, 'owner', testId)
    await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
    await edit(a.page, 'Bản X')
    await edit(a.page, 'Bản Y')
    const reuse = async (text: string) => {
      const copy = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === text)
      await inHub(request, testId, 'promote', copy?.id)
      await toNextDevice()
    }
    const latest = async () => (await captured(request, testId)).snapshots.filter((s) => s.latest).map(noteOf)

    // Nothing unsent: the copy used again comes back without a word.
    await reuse('Bản X')
    await reopen(a.page)
    await expectSoon(note(a.page)).toHaveValue('Bản X')
    await waitForSyncEvent(a.page, { type: 'restored', ok: true, conflict: false })
    await expectNoNotice(a.page)

    // Changed here before the owner chose a copy: that copy wins, the change stays in the history.
    await editWithoutGate(a, 'Sửa trước khi dùng lại')
    await reuse('Bản Y')
    await reopen(a.page)
    await expectSoon(note(a.page)).toHaveValue('Bản Y')
    await expectSoon(notice(a.page)).toContainText('bản của máy này được giữ trong lịch sử')
    const kept = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === 'Sửa trước khi dùng lại')
    expect(kept && [kept.latest, kept.edited]).toEqual([false, true])

    // Changed here after: the change is newer.
    await reuse('Bản X')
    await editWithoutGate(a, 'Sửa sau khi dùng lại')
    await reopen(a.page)
    await expectSoon(notice(a.page)).toContainText('Trang dùng bản mới hơn của máy này')
    await expect(note(a.page)).toHaveValue('Sửa sau khi dùng lại')
    expect(await latest()).toEqual(['Sửa sau khi dùng lại'])
  })

  test('after a reset each device asks what its old data is; until then nothing is sent or replaced', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await inHub(request, testId, 'reset')
    const posts = snapshotPosts(await captured(request, testId)).length
    // No answer: the app works, and the next visit asks again.
    for (let visit = 0; visit < 2; visit++) {
      await reopen(a.page)
      await expectSoon(resetNotice(a.page)).toBeVisible()
      await saveNote(a.page, NEW)
      await hidePage(a.page)
      await expectNoNewPosts(request, testId, posts)
      await showPage(a.page)
    }
    await resetNotice(a.page).getByRole('button', { name: 'Giữ dữ liệu' }).click()
    await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
    const [kept, ...others] = (await captured(request, testId)).snapshots
    expect(others).toEqual([])
    expect(kept && [noteOf(kept), kept.edited, kept.meta.baseVersion]).toEqual([NEW, true, null])

    await reopen(b.page)
    await expectSoon(resetNotice(b.page)).toBeVisible()
    await expect(note(b.page)).toHaveValue(OLD)
    await resetNotice(b.page).getByRole('button', { name: 'Xoá khỏi máy này' }).click()
    await expect(note(b.page)).toHaveValue(OLD)
    await resetNotice(b.page).getByRole('button', { name: 'Chạm lần nữa để xoá hẳn' }).click()
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'restored', ok: true, conflict: false })
    await expectNoNotice(b.page)
    expect((await captured(request, testId)).snapshots.map(noteOf)).toEqual([NEW])
  })

  test('deleting the old data leaves excluded storage alone, and the app starts as on a new device', async ({
    browser,
    request,
  }) => {
    const { b, testId } = await twoDevices(browser, OLD)
    await b.page.evaluate(() => localStorage.setItem('sb-project-auth-token', 'phiên của B'))
    await putRecord(b.page, 'b-only-db', 1, 'của B')
    await inHub(request, testId, 'reset')
    await reopen(b.page)
    await resetNotice(b.page).getByRole('button', { name: 'Xoá khỏi máy này' }).click()
    await resetNotice(b.page).getByRole('button', { name: 'Chạm lần nữa để xoá hẳn' }).click()
    await expectSoon(note(b.page)).toHaveValue('Xin chào, đồng bộ!')
    await waitForSyncEvent(b.page, { type: 'pushed', reason: 'start' })
    const stored = await storedOn(b.page)
    expect(stored.localStorage['sb-project-auth-token']).toBe('phiên của B')
    expect(Object.keys(stored.databases)).toEqual(['sample-app'])
    const { snapshots } = await captured(request, testId)
    expect(snapshots.map((s) => [noteOf(s), s.edited])).toEqual([['Xin chào, đồng bộ!', false]])
  })

  test('asks also when only what the page’s own list keeps on the device is left from before', async ({
    browser,
    request,
  }) => {
    const testId = randomUUID()
    const [a, b] = [await newDevice(browser), await newDevice(browser)]
    await openSampleApp(a.context, a.page, 'owner', testId, '/?exclude=1')
    await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
    await edit(a.page, NEW)
    await openSampleApp(b.context, b.page, 'owner', testId, '/?exclude=1')
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'restored', ok: true })
    await b.page.evaluate(() => localStorage.setItem('nháp:PIN', 'của khách trước'))
    await inHub(request, testId, 'reset')
    // The owner keeps the data for the page as it is now: from then on B holds the very same, and the PIN.
    await reopen(a.page, '/?exclude=1')
    await resetNotice(a.page).getByRole('button', { name: 'Giữ dữ liệu' }).click()
    await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
    await reopen(b.page, '/?exclude=1')
    await resetNotice(b.page).getByRole('button', { name: 'Xoá khỏi máy này' }).click()
    await resetNotice(b.page).getByRole('button', { name: 'Chạm lần nữa để xoá hẳn' }).click()
    await waitForSyncEvent(b.page, { type: 'restored', ok: true })
    await expectSoon(note(b.page)).toHaveValue(NEW)
    expect((await storedOn(b.page)).localStorage).not.toHaveProperty('nháp:PIN')
    expect((await captured(request, testId)).snapshots.map(noteOf)).toEqual([NEW])
  })

  test('deleting the old data takes along what the page’s own list keeps on the device', async ({
    browser,
    request,
  }) => {
    const testId = randomUUID()
    const { context, page } = await newDevice(browser)
    await openSampleApp(context, page, 'owner', testId, '/?exclude=1')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await edit(page, OLD)
    await page.evaluate(() => {
      localStorage.setItem('nháp:PIN', 'của khách trước')
      localStorage.setItem('sb-project-auth-token', 'phiên của máy')
    })
    for (const name of ['sample-cache', 'firebaseLocalStorageDb']) await putRecord(page, name, 1, 'của máy')
    await inHub(request, testId, 'reset')
    await reopen(page, '/?exclude=1')
    await resetNotice(page).getByRole('button', { name: 'Xoá khỏi máy này' }).click()
    await resetNotice(page).getByRole('button', { name: 'Chạm lần nữa để xoá hẳn' }).click()
    await expectSoon(note(page)).toHaveValue('Xin chào, đồng bộ!')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    const stored = await storedOn(page)
    expect(Object.keys(stored.localStorage).sort()).toEqual([
      'sample:init',
      'sample:note',
      'sample:settings',
      'sb-project-auth-token',
    ])
    expect(Object.keys(stored.databases).sort()).toEqual(['firebaseLocalStorageDb', 'sample-app'])
  })
})

test.describe('wrong clocks', () => {
  for (const [direction, shift] of [
    ['behind', -86_400_000],
    ['ahead', 86_400_000],
  ] as const) {
    test(`a device whose clock is a day ${direction} takes part like any other`, async ({ browser, request }) => {
      const testId = randomUUID()
      const a = await newDevice(browser)
      const b = await newDevice(browser)
      await b.context.addInitScript((shift) => {
        const real = Date.now
        Date.now = () => real() + shift
      }, shift)
      await openSampleApp(a.context, a.page, 'owner', testId)
      await waitForSyncEvent(a.page, { type: 'pushed', reason: 'start' })
      await edit(a.page, 'Từ A')
      await openSampleApp(b.context, b.page, 'owner', testId)
      await expectSoon(note(b.page)).toHaveValue('Từ A')
      await waitForSyncEvent(b.page, { type: 'restored', ok: true })

      // An upload based on the latest snapshot always becomes the latest.
      await edit(b.page, 'Từ B')
      const { snapshots } = await captured(request, testId)
      expect(snapshots.filter((s) => s.latest).map(noteOf)).toEqual(['Từ B'])
      await reopen(a.page)
      await expectSoon(note(a.page)).toHaveValue('Từ B')
      await waitForSyncEvent(a.page, { type: 'restored', ok: true })

      // In a conflict the real order counts: B changes the data first, A later.
      await editWithoutGate(b, 'B sửa trước')
      await edit(a.page, 'A sửa sau')
      await reopen(b.page)
      await expectSoon(note(b.page)).toHaveValue('A sửa sau')
      await waitForSyncEvent(b.page, { type: 'restored', ok: true })
      // And the other way round.
      await edit(a.page, 'A sửa trước')
      await editWithoutGate(b, 'B sửa sau')
      await reopen(b.page)
      await expectSoon(notice(b.page)).toContainText('Trang dùng bản mới hơn của máy này')
      await expectSoon(note(b.page)).toHaveValue('B sửa sau')
    })
  }
})

test.describe('a restore that goes wrong', () => {
  test('a damaged chunk changes nothing', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    let damaged = 0
    await b.context.route(`**${SYNC_SNAPSHOT_PATH}?*`, async (route) => {
      const response = await route.fetch()
      damaged++
      await route.fulfill({ response, body: (await response.text()).replace(NEW, 'Bản mới từ máy X') })
    })
    const before = await storedOn(b.page)
    const loadsBefore = await loads(b.page)
    const posts = snapshotPosts(await captured(request, testId)).length
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('Chưa lấy được dữ liệu mới hơn')
    expect(damaged).toBe(1)
    await expectSoon(note(b.page)).toHaveValue(OLD)
    expect(await storedOn(b.page)).toEqual(before)
    expect(await loads(b.page)).toBe(loadsBefore + 1)
    await hidePage(b.page)
    await expectNoNewPosts(request, testId, posts)
  })

  test('offline at open changes nothing; the data arrives once the gate answers', async ({ browser }) => {
    const { a, b } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    await cutOff(b)
    const asked = b.page.waitForEvent('requestfailed')
    const before = await storedOn(b.page)
    const loadsBefore = await loads(b.page)
    await reopen(b.page)
    await asked
    await expectSoon(note(b.page)).toHaveValue(OLD)
    expect(await storedOn(b.page)).toEqual(before)
    expect(await loads(b.page)).toBe(loadsBefore + 1)
    await expectNoNotice(b.page)
    await reconnect(b)
    await b.page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expectSoon(note(b.page)).toHaveValue(NEW)
  })

  test('a page in use before the gate answered is not reloaded; the notice offers it', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    await cutOff(b)
    const asked = b.page.waitForEvent('requestfailed')
    await reopen(b.page)
    await asked
    await note(b.page).click()
    await note(b.page).pressSequentially('Đang gõ dở')
    const before = await loads(b.page)
    await reconnect(b)
    await b.page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expectSoon(notice(b.page)).toContainText('Thiết bị khác có dữ liệu mới hơn')
    await expectSoon(note(b.page)).toHaveValue(/Đang gõ dở/)
    expect(await loads(b.page)).toBe(before)
    // Even when the user saves before choosing the other version: the choice counts, and what was saved is kept.
    await saveNote(b.page, 'Lưu trước khi tải lại')
    await notice(b.page).getByRole('button', { name: 'Tải lại trang' }).click()
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await expectSoon(notice(b.page)).toContainText('bản của máy này được giữ trong lịch sử')
    const kept = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === 'Lưu trước khi tải lại')
    expect(kept && [kept.latest, kept.meta.reason]).toEqual([false, 'archive'])
  })

  test('closed half-way: no tab runs the app or pushes until the restore is complete', async ({ browser, request }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await putRecord(b.page, 'zz-second', 1, 'cũ')
    await pushNow(b.page)
    await reopen(a.page)
    await waitForSyncEvent(a.page, { type: 'restored', ok: true })
    await putRecord(a.page, 'zz-second', 1, 'mới')
    await edit(a.page, NEW)
    const posts = snapshotPosts(await captured(request, testId)).length

    // The restore hangs at its second database: the first one is new by then, localStorage still old.
    await b.page.addInitScript((flag) => {
      if (localStorage.getItem(flag) === null) return
      const open = IDBFactory.prototype.open
      let opened = 0
      IDBFactory.prototype.open = function (name: string, version?: number) {
        // The first time it is only read, to see whether the device's data has changed since the decision.
        return name === 'zz-second' && ++opened > 1 ? ({} as IDBOpenDBRequest) : open.call(this, name, version)
      }
    }, FLAG)
    const noteInDatabase = () =>
      b.page.evaluate(async () => {
        const result = <T>(request: IDBRequest<T>) =>
          new Promise<T>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          })
        const db = await result(indexedDB.open('sample-app'))
        const record = await result(db.transaction('files').objectStore('files').get('note'))
        db.close()
        return record.blob.text()
      })
    await b.page.goto(SYNC_E2E_ORIGIN, { waitUntil: 'commit' })
    // For a moment it covers the app of the page that decided to restore; then the app is gone.
    const waiting = b.page.getByRole('status').filter({ hasText: 'Đang lấy dữ liệu mới từ thiết bị khác…' })
    await expectSoon(waiting).toBeVisible()
    await expectSoon(note(b.page)).toHaveCount(0)
    await expect.poll(noteInDatabase).toBe(NEW)
    expect(await b.page.evaluate(() => localStorage.getItem('sample:note'))).toBe(OLD)

    // Another tab waits instead of running the app on the mixture.
    const second = await b.context.newPage()
    await second.goto(SYNC_E2E_ORIGIN, { waitUntil: 'commit' })
    await expect(second.getByRole('status')).toHaveText('Đang lấy dữ liệu mới từ thiết bị khác…')
    await expectNoNewPosts(request, testId, posts)
    await b.page.close()

    await expectSoon(note(second)).toHaveValue(NEW)
    const stored = await storedOn(second)
    expect(stored.localStorage['sample:note']).toBe(NEW)
    expect(stored.localStorage).not.toHaveProperty(FLAG)
    expect(stored.databases['zz-second']?.stores.items?.sort()).toEqual(['cũ', 'mới'])
    expect((await captured(request, testId)).snapshots.filter((s) => s.latest).map(noteOf)).toEqual([NEW])
  })

  test('the mark of the restore is gone and the owner changes something before it is tried again: the change wins', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    await loseFlag(b)
    // The gate answers the first page load only: the second one runs the app without the mark, and without a network.
    let states = 0
    const stateRequests = `**${SYNC_STATE_PATH}*`
    await b.context.route(stateRequests, (route) => (++states === 1 ? route.continue() : route.abort()))
    const asked = b.page.waitForEvent('requestfailed', (request) => request.url().includes(SYNC_STATE_PATH))
    await reopen(b.page)
    await asked
    await expectSoon(appStatus(b.page)).toHaveText('Sẵn sàng')
    await saveNote(b.page, 'Sửa trước khi thử lại')
    await hidePage(b.page)
    await showPage(b.page)
    await b.context.unroute(stateRequests)
    await b.page.evaluate((key) => sessionStorage.removeItem(key), NO_FLAG)
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('Trang dùng bản mới hơn của máy này')
    await expect(note(b.page)).toHaveValue('Sửa trước khi thử lại')
    const { snapshots } = await captured(request, testId)
    expect(snapshots.filter((s) => s.latest).map(noteOf)).toEqual(['Sửa trước khi thử lại'])
    expect(snapshots.map(noteOf)).toContain(NEW)
  })

  test('a change made in another window while the page reloads is kept in the history', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    // Without sync.js, like a worker or a window that was open before the page had sync.
    const other = await b.context.newPage()
    await other.goto(`${SYNC_E2E_ORIGIN}/__test/blank`)
    let documents = 0
    await b.page.route(`${SYNC_E2E_ORIGIN}/`, async (route) => {
      if (++documents === 2) await other.evaluate(() => localStorage.setItem('sample:note', 'Sửa ở cửa sổ khác'))
      await route.continue()
    })
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('bản của máy này được giữ trong lịch sử')
    await expectSoon(note(b.page)).toHaveValue(NEW)
    const kept = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === 'Sửa ở cửa sổ khác')
    expect(kept && [kept.latest, kept.edited, kept.meta.reason]).toEqual([false, true, 'archive'])
  })

  /** Writing fails twice on B; the owner opens the page without sync and changes something there. */
  const giveUpOnB = async (browser: Browser, request: APIRequestContext) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    const posts = snapshotPosts(await captured(request, testId)).length
    await b.page.evaluate(() => sessionStorage.setItem('e2e:full', '1'))
    await b.page.addInitScript((flag) => {
      if (!sessionStorage.getItem('e2e:full') || localStorage.getItem(flag) !== '1') return
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (this === localStorage) throw new DOMException('no room', 'QuotaExceededError')
        setItem.call(this, key, value)
      }
    }, FLAG)
    await b.page.goto(SYNC_E2E_ORIGIN, { waitUntil: 'commit' })
    const failed = b.page.getByRole('alert')
    const giveUp = failed.getByRole('button', { name: 'Mở trang, không đồng bộ lần này' })
    await expectSoon(failed).toContainText('Chưa ghi được dữ liệu vào máy này')
    await expect(giveUp).toHaveCount(0)
    await failed.getByRole('button', { name: 'Thử lại' }).click()
    await expectSoon(giveUp).toBeVisible()
    // Drawn for a phone, although the page's own <meta name="viewport"> is skipped with the rest of the page.
    expect(await b.page.evaluate(() => innerWidth)).toBe(b.page.viewportSize()?.width)
    expect((await giveUp.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await giveUp.click()
    await expectSoon(appStatus(b.page)).toHaveText('Sẵn sàng')
    await saveNote(b.page, 'Sửa khi không đồng bộ')
    await hidePage(b.page)
    await expectNoNewPosts(request, testId, posts)
    await showPage(b.page)
    await b.page.evaluate(() => sessionStorage.removeItem('e2e:full'))
    return { b, testId, posts }
  }
  const expectKeptAndReplaced = async (
    { b, testId }: Awaited<ReturnType<typeof giveUpOnB>>,
    request: APIRequestContext,
  ) => {
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await expectSoon(notice(b.page)).toContainText('bản của máy này được giữ trong lịch sử')
    const kept = (await captured(request, testId)).snapshots.find((s) => noteOf(s) === 'Sửa khi không đồng bộ')
    expect(kept && [kept.latest, kept.edited]).toEqual([false, true])
  }

  test('when writing fails again and again the owner can open the page; what he changes there is not lost', async ({
    browser,
    request,
  }) => {
    const given = await giveUpOnB(browser, request)
    await reopen(given.b.page)
    await expectKeptAndReplaced(given, request)
  })

  test('that choice is not lost with localStorage: the restore is never written over what he changed', async ({
    browser,
    request,
  }) => {
    const given = await giveUpOnB(browser, request)
    // The app empties localStorage, and with it the flag that says the page was opened without sync.
    await given.b.page.evaluate((flag) => localStorage.removeItem(flag), FLAG)
    await reopen(given.b.page)
    await expectKeptAndReplaced(given, request)
  })

  test('what he changed without sync counts as from before a reset of the page: he is asked', async ({
    browser,
    request,
  }) => {
    const { b, testId, posts } = await giveUpOnB(browser, request)
    await inHub(request, testId, 'reset')
    await reopen(b.page)
    await expectSoon(resetNotice(b.page)).toBeVisible()
    await expect(note(b.page)).toHaveValue('Sửa khi không đồng bộ')
    await hidePage(b.page)
    await expectNoNewPosts(request, testId, posts)
  })

  test('not enough room: the old data comes back complete, and nothing half-written is pushed', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    const before = await storedOn(b.page)
    const posts = snapshotPosts(await captured(request, testId)).length
    // Writing the new note fails, after IndexedDB was already replaced.
    await b.page.addInitScript((text) => {
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (value === text) throw new DOMException('no room', 'QuotaExceededError')
        setItem.call(this, key, value)
      }
    }, NEW)
    await reopen(b.page)
    await expectSoon(notice(b.page)).toContainText('Chưa lấy được dữ liệu mới hơn')
    await expectSoon(note(b.page)).toHaveValue(OLD)
    expect(await storedOn(b.page)).toEqual(before)
    await hidePage(b.page)
    await expectNoNewPosts(request, testId, posts)
  })

  test('a database that another tab blocks: asks to close that tab, then finishes by itself', async ({
    browser,
    request,
  }) => {
    const { a, b, testId } = await twoDevices(browser, OLD)
    // Another version, so the database must be created again, which an open connection blocks.
    await putRecord(b.page, 'extra', 9, 'của B')
    await putRecord(a.page, 'extra', 4, 'của A')
    await edit(a.page, NEW)
    const holder = await holdDatabase(b, 'extra')
    await reopen(b.page)
    const ask = b.page.getByRole('status').filter({ hasText: 'Hãy đóng các tab khác của trang này' })
    await expectSoon(ask).toBeVisible()
    // "Visible" only means laid out: the browser must also draw this page, which holds nothing of the app.
    await b.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    const posts = snapshotPosts(await captured(request, testId)).length
    // Giving up and opening the page again changes nothing: it still waits.
    await reopen(b.page)
    await expectSoon(ask).toBeVisible()
    await expect(note(b.page)).toHaveCount(0)
    await expectNoNewPosts(request, testId, posts)
    await holder.close()
    await expectSoon(note(b.page)).toHaveValue(NEW)
    expect((await storedOn(b.page)).databases.extra).toEqual({ version: 4, stores: { items: ['của A'] } })
  })

  test('an open connection of another tab does not stop a restore of the same structure', async ({ browser }) => {
    const { a, b } = await twoDevices(browser, OLD)
    await edit(a.page, NEW)
    await holdDatabase(b, 'sample-app')
    await reopen(b.page)
    await expectSoon(note(b.page)).toHaveValue(NEW)
    await waitForSyncEvent(b.page, { type: 'restored', ok: true, conflict: false })
    await expectNoNotice(b.page)
  })
})
