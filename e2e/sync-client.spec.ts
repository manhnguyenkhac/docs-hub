// sync.js in a real browser against the gate test double (e2e/sync/server.ts), docs/ARCHITECTURE.md §4.6.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import {
  type EncodedValue,
  type SnapshotPayload,
  type StoreDump,
  SYNC_CHUNK_MAX_BYTES,
  SYNC_MARKER_HEADER,
  SYNC_META_HEADER,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
} from '../apps/gate/src/sync-protocol.ts'
import { E2E_PAGE_EXCLUDE, SYNC_E2E_ORIGIN } from './sync/constants.ts'
import {
  appStatus,
  type CapturedSnapshot,
  captured,
  eventCount,
  expectNoNewPosts,
  hidePage,
  inHub,
  openSampleApp,
  parsePayload,
  saveNote,
  setRole,
  sha256,
  showPage,
  snapshotPosts,
  syncEvents,
  waitForSyncEvent,
} from './sync/helpers.ts'

const SYNC_SCRIPT = path.resolve(import.meta.dirname, '../apps/gate/dist/client/sync.js')

function store(payload: SnapshotPayload, name: string): StoreDump {
  const db = payload.indexedDB.find((d) => d.name === 'sample-app')
  const found = db?.stores.find((s) => s.name === name)
  if (!found) throw new Error(`store ${name} missing from the snapshot`)
  return found
}

function record(dump: StoreDump, key: EncodedValue): Record<string, EncodedValue> | undefined {
  return dump.records.find(([k]) => k === key)?.[1] as Record<string, EncodedValue> | undefined
}

const localValue = (payload: SnapshotPayload, key: string) => payload.localStorage.find(([k]) => k === key)?.[1]

const nativeStorageMethods = (page: Page) =>
  page.evaluate(() =>
    [Storage.prototype.setItem, IDBObjectStore.prototype.put, IDBFactory.prototype.deleteDatabase].every((fn) =>
      fn.toString().includes('[native code]'),
    ),
  )

const FETCH_LOG = 'e2e:sync-fetches'

/** Logs every snapshot fetch of sync.js (reason, keepalive) in sessionStorage, which survives leaving the page. */
async function logSnapshotFetches(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, path, header }) => {
      const original = window.fetch
      window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        try {
          if (String(input).startsWith(path)) {
            const meta = JSON.parse(((init?.headers ?? {}) as Record<string, string>)[header] ?? '{}') as {
              reason?: string
            }
            const log = JSON.parse(sessionStorage.getItem(key) ?? '[]') as unknown[]
            log.push({ reason: meta.reason, keepalive: init?.keepalive === true })
            sessionStorage.setItem(key, JSON.stringify(log))
          }
        } catch {
          // Logging only.
        }
        return original.call(this, input, init)
      } as typeof window.fetch
    },
    { key: FETCH_LOG, path: SYNC_SNAPSHOT_PATH, header: SYNC_META_HEADER },
  )
}

async function fetchLog(page: Page): Promise<{ reason: string; keepalive: boolean }[]> {
  return page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? '[]'), FETCH_LOG)
}

/** Hides and shows the page once so everything written so far is pushed; later checks start from a clean state. */
async function settle(page: Page): Promise<void> {
  const after = await eventCount(page)
  await hidePage(page)
  await waitForSyncEvent(page, { reason: 'hidden' }, after)
  await showPage(page)
}

async function latest(request: Parameters<typeof captured>[0], testId: string): Promise<CapturedSnapshot | undefined> {
  return (await captured(request, testId)).snapshots.at(-1)
}

test.describe('sync.js', () => {
  test('owner: snapshot contains localStorage and IndexedDB of the sample app', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    const first = (await captured(request, testId)).snapshots[0]
    // The app's sample data: nobody has changed anything yet.
    expect(first?.meta).toMatchObject({ reason: 'start', baseVersion: null, idx: 0, count: 1, edited: false, reset: 0 })
    await settle(page)

    const state = await captured(request, testId)
    const snap = state.snapshots.at(-1) as CapturedSnapshot
    const payload = parsePayload(snap)
    expect(localValue(payload, 'sample:init')).toBe('1')
    expect(localValue(payload, 'sample:note')).toBe('Xin chào, đồng bộ!')
    expect(JSON.parse(localValue(payload, 'sample:settings') ?? '{}')).toEqual({ theme: 'tối', fontSize: 16 })
    expect(payload.indexedDB.map((d) => [d.name, d.version])).toEqual([['sample-app', 2]])
    const db = payload.indexedDB[0]
    expect(db?.stores.map((s) => s.name)).toEqual(['byDate', 'files', 'log'])
    expect(store(payload, 'files')).toMatchObject({
      keyPath: 'id',
      autoIncrement: false,
      indexes: [{ name: 'bySavedAt', keyPath: 'savedAt', unique: false, multiEntry: false }],
    })
    expect(store(payload, 'log')).toMatchObject({ keyPath: null, autoIncrement: true, indexes: [] })
    expect(store(payload, 'byDate')).toMatchObject({ keyPath: null, autoIncrement: false })
    for (const s of state.snapshots) expect([s.checksumOk, s.utf8Ok]).toEqual([true, true])
    const syncRequests = state.requests.filter((r) => r.path.startsWith('/__hub/sync/'))
    expect(syncRequests.length).toBeGreaterThan(1)
    expect(syncRequests.every((r) => r.marker)).toBe(true)
  })

  test('Blob, Date, typed arrays, Map and Set keep their types (decoded in another browser context)', async ({
    browser,
    context,
    page,
    request,
  }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)
    const snap = (await latest(request, testId)) as CapturedSnapshot

    const other = await browser.newContext()
    const reader = await other.newPage()
    await reader.goto(`${SYNC_E2E_ORIGIN}/__test/blank`)
    const decoded = await reader.evaluate(async (text) => {
      const codecUrl = '/__test/codec.js'
      const { decodeValue } = await import(codecUrl)
      const payload = JSON.parse(text)
      const db = payload.indexedDB.find((d: { name: string }) => d.name === 'sample-app')
      const storeOf = (name: string) => db.stores.find((s: { name: string }) => s.name === name)
      const photo = decodeValue(storeOf('files').records.find((r: unknown[]) => r[0] === 'photo')[1])
      const [dateKey, dateValue] = storeOf('byDate').records[0].map(decodeValue)
      const log = decodeValue(storeOf('log').records[0][1])
      return {
        blob: photo.blob instanceof Blob,
        blobType: photo.blob.type,
        blobBytes: Array.from(new Uint8Array(await photo.blob.arrayBuffer())),
        savedAt: photo.savedAt instanceof Date ? photo.savedAt.getTime() : null,
        bytes: photo.bytes instanceof Uint8Array ? Array.from(photo.bytes) : null,
        tags: photo.tags instanceof Set ? Array.from(photo.tags) : null,
        size: photo.size instanceof Map ? Array.from(photo.size) : null,
        dateKey: dateKey instanceof Date ? dateKey.getTime() : null,
        dateValue,
        logAt: log.at instanceof Date ? log.at.getTime() : null,
        logText: log.text,
      }
    }, snap.payload)
    await other.close()

    expect(decoded).toEqual({
      blob: true,
      blobType: 'image/png',
      blobBytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      savedAt: Date.UTC(2026, 11, 7, 1, 2, 3, 456),
      bytes: [0, 1, 127, 128, 255],
      tags: ['ảnh', 'mẫu'],
      size: [
        ['w', 1],
        ['h', 1],
      ],
      dateKey: Date.UTC(2026, 0, 1),
      dateValue: 'Ngày đầu năm',
      logAt: Date.UTC(2026, 11, 7),
      logText: 'Khởi tạo',
    })
  })

  test('pushes local changes when the page becomes hidden', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)
    const before = (await latest(request, testId)) as CapturedSnapshot

    await saveNote(page, 'Họp nhóm lúc 9 giờ')
    const after = await eventCount(page)
    await hidePage(page)
    await waitForSyncEvent(page, { type: 'pushed', reason: 'hidden' }, after)

    const snap = (await latest(request, testId)) as CapturedSnapshot
    expect(snap.id).not.toBe(before.id)
    const { deviceId } = before.meta
    expect(snap.meta).toMatchObject({ reason: 'hidden', deviceId, baseVersion: before.id, edited: true })
    const payload = parsePayload(snap)
    expect(localValue(payload, 'sample:note')).toBe('Họp nhóm lúc 9 giờ')
    const blob = record(store(payload, 'files'), 'note')?.blob as Record<string, string>
    expect(blob.$t).toBe('Blob')
    expect(blob.type).toBe('text/plain;charset=utf-8')
    expect(Buffer.from(blob.b64 ?? '', 'base64').toString('utf8')).toBe('Họp nhóm lúc 9 giờ')
  })

  test('delivers prepared changes when the user leaves the page (keepalive)', async ({ context, page, request }) => {
    await logSnapshotFetches(page)
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)
    const fetchesBefore = (await fetchLog(page)).length

    const after = await eventCount(page)
    await saveNote(page, 'Ghi chú trước khi rời trang')
    await waitForSyncEvent(page, { type: 'prepared', changed: true }, after)
    await page.goto('about:blank')

    await expect
      .poll(async () => {
        const snap = await latest(request, testId)
        return snap ? localValue(parsePayload(snap), 'sample:note') : undefined
      })
      .toBe('Ghi chú trước khi rời trang')
    const snap = (await latest(request, testId)) as CapturedSnapshot
    expect(['pagehide', 'hidden']).toContain(snap.meta.reason)
    // Back on the origin (same tab, so the same sessionStorage): the request was sent once, with keepalive.
    await page.goto(`${SYNC_E2E_ORIGIN}/__test/blank`)
    expect((await fetchLog(page)).slice(fetchesBefore)).toEqual([{ reason: snap.meta.reason, keepalive: true }])
  })

  test('does not upload again when nothing changed, also after a reload', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)
    const posts = snapshotPosts(await captured(request, testId)).length

    for (let i = 0; i < 2; i++) {
      const after = await eventCount(page)
      await hidePage(page)
      await waitForSyncEvent(page, { type: 'unchanged', reason: 'hidden' }, after)
      await showPage(page)
    }
    await page.reload()
    await expect(appStatus(page)).toHaveText('Sẵn sàng')
    await waitForSyncEvent(page, { type: 'unchanged', reason: 'start' })
    expect(snapshotPosts(await captured(request, testId))).toHaveLength(posts)
  })

  test('uploads a 4 MB snapshot in UTF-8-safe chunks within the limit, and not each time the page is hidden', async ({
    context,
    page,
    request,
  }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)

    // Counted before the write: the snapshot is prepared 2 s after it, on a slow machine before the page is hidden.
    const after = await eventCount(page)
    const sha = await page.evaluate(async () => {
      const bytes = new Uint8Array(4 * 1024 * 1024)
      for (let i = 0; i < bytes.length; i += 65_536) crypto.getRandomValues(bytes.subarray(i, i + 65_536))
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('sample-app')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite')
        tx.objectStore('files').put({ id: 'big', blob: new Blob([bytes]), savedAt: new Date() })
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      db.close()
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
    })
    // 23 rows of the day's quota: too many to send whenever somebody looks at another app for a moment.
    const posts = snapshotPosts(await captured(request, testId)).length
    await hidePage(page)
    await waitForSyncEvent(page, { type: 'prepared', chunks: 23 }, after)
    await expectNoNewPosts(request, testId, posts)
    // The next visit sends it.
    await page.reload()
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start', chunks: 23 })

    const state = await captured(request, testId)
    const snap = state.snapshots.at(-1) as CapturedSnapshot
    expect(snap.chunkBytes).toHaveLength(23)
    for (const bytes of snap.chunkBytes) expect(bytes).toBeLessThanOrEqual(SYNC_CHUNK_MAX_BYTES)
    expect([snap.checksumOk, snap.utf8Ok]).toEqual([true, true])
    const chunks = state.requests.filter((r) => r.meta?.upload === snap.meta.upload)
    expect(chunks.map((r) => [r.meta?.idx, r.status])).toEqual(
      Array.from({ length: 23 }, (_, idx) => [idx, idx < 22 ? 202 : 201]),
    )
    const big = record(store(parsePayload(snap), 'files'), 'big')?.blob as Record<string, string>
    expect(sha256(Buffer.from(big.b64 ?? '', 'base64'))).toBe(sha)
  })

  for (const [role, status] of [
    ['viewer', 403],
    ['missing', 404],
  ] as const) {
    test(`${role} (${status}): never uploads and restores native storage methods`, async ({
      context,
      page,
      request,
    }) => {
      const testId = await openSampleApp(context, page, role)
      await waitForSyncEvent(page, { type: 'disabled', status })
      await expect.poll(() => nativeStorageMethods(page)).toBe(true)
      await saveNote(page, 'Không đồng bộ')
      await hidePage(page)
      await expectNoNewPosts(request, testId, 0)
      const state = await captured(request, testId)
      expect(snapshotPosts(state)).toHaveLength(0)
      const syncRequests = state.requests.filter((r) => r.path.startsWith('/__hub/sync/'))
      expect(syncRequests.map((r) => [r.path, r.status])).toEqual([['/__hub/sync/state', status]])
      expect((await syncEvents(page)).map((e) => e.type)).toEqual(['disabled'])
    })
  }

  test('app keeps working when the sync endpoints fail', async ({ context, page }) => {
    const errors: Error[] = []
    page.on('pageerror', (error) => errors.push(error))
    await openSampleApp(context, page, 'broken')
    await waitForSyncEvent(page, { type: 'failed', reason: 'start', status: 500 })
    await saveNote(page, 'Vẫn lưu được khi lỗi')
    await page.reload()
    await expect(appStatus(page)).toHaveText('Sẵn sàng')
    await expect(page.getByRole('textbox', { name: 'Ghi chú' })).toHaveValue('Vẫn lưu được khi lỗi')
    expect(errors).toEqual([])
  })

  test('a second device does not overwrite existing data: it takes it over and pushes nothing', async ({
    browser,
    context,
    page,
    request,
  }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await saveNote(page, 'Ghi chú từ máy thứ nhất')
    await settle(page)
    const before = await captured(request, testId)
    const fromA = before.snapshots.at(-1) as CapturedSnapshot

    const contextB = await browser.newContext()
    const pageB = await contextB.newPage()
    await openSampleApp(contextB, pageB, 'owner', testId)
    await expect(pageB.getByRole('textbox', { name: 'Ghi chú' })).toHaveValue('Ghi chú từ máy thứ nhất')
    await waitForSyncEvent(pageB, { type: 'unchanged', reason: 'start' })
    await hidePage(pageB)
    await expectNoNewPosts(request, testId, snapshotPosts(before).length)
    const state = await captured(request, testId)
    await contextB.close()
    expect(state.snapshots.map((s) => [s.id, s.latest])).toEqual(before.snapshots.map((s) => [s.id, s.id === fromA.id]))
  })

  test('leaves auth SDK storage and the page exclusions out of the snapshot', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner', undefined, '/?exclude=1')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await page.evaluate(async () => {
      localStorage.setItem('sb-project-auth-token', '{"access_token":"not-a-real-token"}')
      localStorage.setItem('firebase:authUser:key:[DEFAULT]', '{"uid":"u"}')
      localStorage.setItem('sample:visible', 'có')
      for (const name of ['firebaseLocalStorageDb', 'sample-cache']) {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open(name, 1)
          req.onupgradeneeded = () => req.result.createObjectStore('items')
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        })
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('items', 'readwrite')
          tx.objectStore('items').put('secret', 'k')
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
        })
        db.close()
      }
    })
    await settle(page)

    const payload = parsePayload((await latest(request, testId)) as CapturedSnapshot)
    const keys = payload.localStorage.map(([k]) => k)
    expect(keys).toContain('sample:visible')
    expect(keys).toContain('sample:note')
    for (const hidden of [
      'sb-project-auth-token',
      'firebase:authUser:key:[DEFAULT]',
      ...E2E_PAGE_EXCLUDE.localStorage,
    ]) {
      expect(keys).not.toContain(hidden)
    }
    expect(payload.indexedDB.map((d) => d.name)).toEqual(['sample-app'])
  })

  test('leaves out exactly what page.json declares, whatever characters the names have', async ({
    context,
    page,
    request,
  }) => {
    const hidden = {
      keys: ['sample:settings', 'nháp:', 'nháp:Đơn hàng "7"', `"mã" <b>&amp;'pin'`],
      databases: ['sample-cache', 'Khoá & "mã"'],
    }
    const sent = {
      keys: ['sample:settings2', 'Nháp:1', 'nhap:1', 'x-nháp:1', `"mã" <b>&'pin'`],
      databases: ['sample-cache-2', 'khoá & "mã"', 'Khoá &amp; "mã"'],
    }
    const testId = await openSampleApp(context, page, 'owner', undefined, '/?exclude=1')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await page.evaluate(
      async ({ keys, databases }) => {
        for (const key of keys) localStorage.setItem(key, 'x')
        for (const name of databases) {
          await new Promise<void>((resolve, reject) => {
            const opened = indexedDB.open(name)
            opened.onsuccess = () => resolve(opened.result.close())
            opened.onerror = () => reject(opened.error)
          })
        }
      },
      { keys: [...hidden.keys, ...sent.keys], databases: [...hidden.databases, ...sent.databases] },
    )
    await settle(page)

    const payload = parsePayload((await latest(request, testId)) as CapturedSnapshot)
    expect(payload.localStorage.map(([key]) => key).sort()).toEqual(['sample:init', 'sample:note', ...sent.keys].sort())
    expect(payload.indexedDB.map(({ name }) => name).sort()).toEqual(['sample-app', ...sent.databases].sort())

    // What stays here is not a change either.
    const posts = snapshotPosts(await captured(request, testId)).length
    await page.evaluate(() => localStorage.setItem('nháp:Đơn hàng "7"', 'y'))
    await hidePage(page)
    await expectNoNewPosts(request, testId, posts)
  })

  test('a tab with the old list sends nothing once the hub has a new one, and the page goes on after its deploy', async ({
    context,
    page,
    request,
  }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await page.evaluate(() => localStorage.setItem('nháp:PIN', '1234'))
    await settle(page)
    expect((await latest(request, testId))?.payload).toContain('nháp:PIN')

    await inHub(request, testId, 'exclude')
    const posts = snapshotPosts(await captured(request, testId)).length
    await saveNote(page, 'Sửa trong tab cũ')
    await hidePage(page)
    await waitForSyncEvent(page, { type: 'disabled', status: 412 })
    await showPage(page)
    await saveNote(page, 'Sửa thêm trong tab cũ')
    await hidePage(page)
    await expectNoNewPosts(request, testId, posts + 1)
    // Opened again before the deploy has finished: the same.
    await page.reload()
    await waitForSyncEvent(page, { type: 'disabled', status: 412 })
    await expect(page.getByRole('textbox', { name: 'Ghi chú' })).toHaveValue('Sửa thêm trong tab cũ')
    await expectNoNewPosts(request, testId, posts + 1)
    expect((await captured(request, testId)).snapshots).toEqual([])

    await page.goto(`${SYNC_E2E_ORIGIN}/?exclude=1`)
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    const { snapshots } = await captured(request, testId)
    expect(snapshots.map(({ edited }) => edited)).toEqual([true])
    const payload = parsePayload(snapshots[0] as CapturedSnapshot)
    expect(localValue(payload, 'sample:note')).toBe('Sửa thêm trong tab cũ')
    expect(snapshots[0]?.payload).not.toContain('nháp:PIN')
    expect(await page.evaluate(() => localStorage.getItem('nháp:PIN'))).toBe('1234')
  })

  test('a second tag of sync.js does nothing, whatever became of the first', async ({ context, page, request }) => {
    const statesOf = async (testId: string) =>
      (await captured(request, testId)).requests.filter((r) => r.path === SYNC_STATE_PATH).length

    const testId = await openSampleApp(context, page, 'owner', undefined, '/?exclude=1&again=1')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    expect(await statesOf(testId)).toBe(1)
    await settle(page)
    expect(
      (await captured(request, testId)).snapshots.map((s) => localValue(parsePayload(s), 'sample:settings')),
    ).toEqual([undefined])

    // "Mở trang, không đồng bộ lần này": not even with its list.
    const posts = snapshotPosts(await captured(request, testId)).length
    const states = await statesOf(testId)
    await page.evaluate(() => {
      localStorage.__docs_hub_sync = '2'
    })
    await page.reload()
    await saveNote(page, 'Không đồng bộ lần này')
    await hidePage(page)
    await expectNoNewPosts(request, testId, posts)
    expect(await statesOf(testId)).toBe(states)
    expect(await nativeStorageMethods(page)).toBe(true)

    const broken = await openSampleApp(context, page, 'owner', undefined, '/?exclude=broken&again=1')
    await saveNote(page, 'Danh sách hỏng')
    await hidePage(page)
    await expectNoNewPosts(request, broken, 0)
    expect(await statesOf(broken)).toBe(0)
  })

  test('sync endpoints refuse requests a browser marks as not same-origin, and never allow CORS', async ({
    context,
    page,
  }) => {
    await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    const url = `${SYNC_E2E_ORIGIN}${SYNC_STATE_PATH}`
    const get = (headers: Record<string, string>) => context.request.get(url, { headers, failOnStatusCode: false })
    expect((await get({ [SYNC_MARKER_HEADER]: '1', 'Sec-Fetch-Site': 'same-origin' })).status()).toBe(200)
    expect((await get({ [SYNC_MARKER_HEADER]: '1' })).status()).toBe(200)
    for (const site of ['same-site', 'cross-site', 'none']) {
      expect((await get({ [SYNC_MARKER_HEADER]: '1', 'Sec-Fetch-Site': site })).status(), site).toBe(403)
    }
    expect((await get({ 'Sec-Fetch-Site': 'same-origin' })).status()).toBe(403)
    const preflight = await context.request.fetch(url, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://sibling.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': SYNC_MARKER_HEADER.toLowerCase(),
      },
      failOnStatusCode: false,
    })
    expect(preflight.ok()).toBe(false)
    expect(Object.keys(preflight.headers()).filter((h) => h.startsWith('access-control-'))).toEqual([])
  })

  test('tells the owner, and nobody else, that the data has become too large to copy', async ({ context, page }) => {
    const testId = await openSampleApp(context, page, 'viewer')
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('album-lon', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('photos')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const tx = db.transaction('photos', 'readwrite')
      for (let i = 0; i < 21; i++) tx.objectStore('photos').put('a'.repeat(1_000_000), i)
      await new Promise((resolve) => {
        tx.oncomplete = resolve
      })
      db.close()
    })
    await page.reload()
    await expect(appStatus(page)).toHaveText('Sẵn sàng')
    await waitForSyncEvent(page, { type: 'disabled' })
    await expect(page.getByText('quá 20 MB')).toHaveCount(0)

    await setRole(context, 'owner', testId)
    await page.reload()
    await waitForSyncEvent(page, { type: 'too-large' })
    const told = page.getByRole('status').filter({ hasText: 'quá 20 MB' })
    await expect(told).toContainText('Dữ liệu vẫn còn trên máy này')
    await expect(told.getByRole('link', { name: 'Xem trên hub' })).toBeVisible()
    await told.getByRole('button', { name: 'Đóng' }).click()
    await expect(told).toHaveCount(0)
  })

  test('sync.js is one small IIFE without globals', async ({ context, page }, testInfo) => {
    test.skip(testInfo.project.name !== 'pixel', 'checks the build output once')
    const script = readFileSync(SYNC_SCRIPT)
    // Raised with restore and conflicts (T5.3) from 24,576 and 9,216, and with the page's own exclusions (T5.6) from
    // 40,960 and 15,360. Private pages are sent with no-store, so every page load downloads it again: keep it small.
    expect(script.byteLength).toBeLessThanOrEqual(44_000)
    expect(gzipSync(script).byteLength).toBeLessThanOrEqual(16_384)
    expect(script.toString('utf8')).not.toMatch(/^\s*(import|export)\b/m)
    await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    expect(await page.evaluate(() => 'docsHubSync' in window)).toBe(false)
    expect(await page.evaluate(() => (window as unknown as Record<symbol, unknown>)[Symbol.for('docs-hub.sync')])).toBe(
      true,
    )
  })
})
