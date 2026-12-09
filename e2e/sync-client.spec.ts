// sync.js in a real browser against the gate test double (e2e/sync/server.ts), docs/ARCHITECTURE.md §4.6.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, type Page, test } from '@playwright/test'
import type { EncodedValue, SnapshotPayload, StoreDump } from '../apps/gate/src/sync-protocol.ts'
import { SYNC_E2E_ORIGIN } from './sync/constants.ts'
import {
  type CapturedSnapshot,
  captured,
  eventCount,
  hidePage,
  openSampleApp,
  parsePayload,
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

/** Hides and shows the page once so everything written so far is pushed; later checks start from a clean state. */
async function settle(page: Page): Promise<void> {
  const after = await eventCount(page)
  await hidePage(page)
  await waitForSyncEvent(page, { reason: 'hidden' }, after)
  await showPage(page)
}

async function saveNote(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Ghi chú' }).fill(text)
  await page.getByRole('button', { name: 'Lưu' }).click()
  await expect(page.getByRole('status')).toHaveText('Đã lưu')
}

async function latest(request: Parameters<typeof captured>[0], testId: string): Promise<CapturedSnapshot | undefined> {
  return (await captured(request, testId)).snapshots.at(-1)
}

test.describe('sync.js', () => {
  test('owner: snapshot contains localStorage and IndexedDB of the sample app', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    const first = (await captured(request, testId)).snapshots[0]
    expect(first?.meta).toMatchObject({ reason: 'start', baseVersion: null, idx: 0, count: 1 })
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
    expect(snap.meta).toMatchObject({ reason: 'hidden', deviceId: before.meta.deviceId, baseVersion: before.id })
    const payload = parsePayload(snap)
    expect(localValue(payload, 'sample:note')).toBe('Họp nhóm lúc 9 giờ')
    const blob = record(store(payload, 'files'), 'note')?.blob as Record<string, string>
    expect(blob.$t).toBe('Blob')
    expect(blob.type).toBe('text/plain;charset=utf-8')
    expect(Buffer.from(blob.b64 ?? '', 'base64').toString('utf8')).toBe('Họp nhóm lúc 9 giờ')
  })

  test('delivers prepared changes when the user leaves the page (keepalive)', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)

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
    await expect(page.getByRole('status')).toHaveText('Sẵn sàng')
    await waitForSyncEvent(page, { type: 'unchanged', reason: 'start' })
    expect(snapshotPosts(await captured(request, testId))).toHaveLength(posts)
  })

  test('uploads a 4 MB snapshot in at most 1.9 MB UTF-8-safe chunks', async ({ context, page, request }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)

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
    const after = await eventCount(page)
    await hidePage(page)
    await waitForSyncEvent(page, { type: 'pushed', reason: 'hidden', chunks: 3 }, after)

    const state = await captured(request, testId)
    const snap = state.snapshots.at(-1) as CapturedSnapshot
    expect(snap.chunkBytes).toHaveLength(3)
    for (const bytes of snap.chunkBytes) expect(bytes).toBeLessThanOrEqual(1_900_000)
    expect([snap.checksumOk, snap.utf8Ok]).toEqual([true, true])
    const posts = state.requests.filter((r) => r.meta?.upload === snap.meta.upload)
    expect(posts.map((r) => [r.meta?.idx, r.status])).toEqual([
      [0, 202],
      [1, 202],
      [2, 201],
    ])
    const big = record(store(parsePayload(snap), 'files'), 'big')?.blob as Record<string, string>
    expect(
      createHash('sha256')
        .update(Buffer.from(big.b64 ?? '', 'base64'))
        .digest('hex'),
    ).toBe(sha)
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
      const native = await page.evaluate(() =>
        [Storage.prototype.setItem, IDBObjectStore.prototype.put, IDBFactory.prototype.deleteDatabase].every((fn) =>
          fn.toString().includes('[native code]'),
        ),
      )
      expect(native).toBe(true)
      await saveNote(page, 'Không đồng bộ')
      await hidePage(page)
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
    await expect(page.getByRole('status')).toHaveText('Sẵn sàng')
    await expect(page.getByRole('textbox', { name: 'Ghi chú' })).toHaveValue('Vẫn lưu được khi lỗi')
    expect(errors).toEqual([])
  })

  test('second device does not overwrite existing data before restore exists', async ({
    browser,
    context,
    page,
    request,
  }) => {
    const testId = await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    await settle(page)
    const before = await captured(request, testId)
    const fromA = before.snapshots.at(-1) as CapturedSnapshot

    const contextB = await browser.newContext()
    const pageB = await contextB.newPage()
    await openSampleApp(contextB, pageB, 'owner', testId)
    await waitForSyncEvent(pageB, { type: 'needs-restore', latestId: fromA.id })
    await saveNote(pageB, 'Ghi chú từ máy thứ hai')
    await hidePage(pageB)
    const state = await captured(request, testId)
    await contextB.close()

    expect(snapshotPosts(state)).toHaveLength(snapshotPosts(before).length)
    expect(state.snapshots.at(-1)?.id).toBe(fromA.id)
  })

  test('sync.js is one small IIFE without globals', async ({ context, page }, testInfo) => {
    test.skip(testInfo.project.name !== 'pixel', 'checks the build output once')
    const script = readFileSync(SYNC_SCRIPT)
    expect(script.byteLength).toBeLessThanOrEqual(24_576)
    expect(gzipSync(script).byteLength).toBeLessThanOrEqual(9_216)
    expect(script.toString('utf8')).not.toMatch(/^\s*(import|export)\b/m)
    await openSampleApp(context, page, 'owner')
    await waitForSyncEvent(page, { type: 'pushed', reason: 'start' })
    expect(await page.evaluate(() => 'docsHubSync' in window)).toBe(false)
    expect(await page.evaluate(() => (window as unknown as Record<symbol, unknown>)[Symbol.for('docs-hub.sync')])).toBe(
      true,
    )
  })
})
