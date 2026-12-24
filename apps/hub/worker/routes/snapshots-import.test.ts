import { env } from 'cloudflare:workers'
import {
  API_TOKEN_SCOPES,
  apiTokens,
  createDb,
  kvCache,
  pageAccess,
  pages,
  rateLimits,
  syncChunks,
  syncSnapshots,
  user,
} from '@docs-hub/db'
import {
  excludeFingerprint,
  IMPORT_DEVICE_ID,
  PageSnapshotsSchema,
  SnapshotImportRulesSchema,
  SYNC_EXCLUDE_PREFIX,
  SYNC_RESET_PREFIX,
  sha256Hex,
} from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_CHUNKS_PER_DAY, readChunk, readSnapshots } from '../../../gate/src/server/sync-store.ts'
import { SYNC_META_HEADER, type SyncUploadMeta } from '../../../gate/src/sync-protocol.ts'
import { nextBackupJob } from '../backup/snapshots.ts'
import { purgeExpired } from '../cron/purge.ts'
import type { CookieJar } from '../test/auth-flow.ts'
import { callHub, errorCode, hubRequest, issueToken, seedPage, signInOwner, worker } from '../test/hub-client.ts'
import { addSnapshot, payloadOf, rowsOf } from '../test/snapshots.ts'

const db = createDb(env.DB)
/** Well before the moment the tests run. */
const at = (hour: number) => new Date(Date.UTC(2026, 9, 1, hour))
const IMPORT = '/api/pages/so-tay/snapshots/import'
const HOUR_MS = 60 * 60 * 1000
let jar: CookieJar

const setNote = async (key: string, value: string) => {
  await db.insert(kvCache).values({ key, value }).onConflictDoUpdate({ target: kvCache.key, set: { value } })
}
/** What the hub notes when it sees the list in page.json. */
async function setExcluded(slug: string, names: string[]): Promise<string> {
  const fingerprint = await excludeFingerprint(names)
  await setNote(SYNC_EXCLUDE_PREFIX + slug, JSON.stringify({ names, fingerprint }))
  return fingerprint
}

beforeEach(async () => {
  const tables = [user, apiTokens, pages, pageAccess, syncSnapshots, syncChunks, kvCache, rateLimits]
  for (const table of tables) await db.delete(table)
  jar = await signInOwner()
  await seedPage(db, 'so-tay', { sync: true, customer: 'Khách A' })
  await setExcluded('so-tay', [])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

interface Upload {
  rows: string[]
  meta: Record<string, unknown>
}

async function prepare(payload: string, change: Partial<SyncUploadMeta> = {}): Promise<Upload> {
  const rows = rowsOf(payload)
  const size = new TextEncoder().encode(payload).byteLength
  const whole = { upload: crypto.randomUUID(), count: rows.length, size, checksum: await sha256Hex(payload) }
  return { rows, meta: { v: 1, ...whole, baseVersion: null, reset: 0, ...change } }
}

async function sendChunk({ rows, meta }: Upload, idx: number, change = {}, path = IMPORT): Promise<Response> {
  const body = rows[idx] ?? ''
  const chunkSize = new TextEncoder().encode(body).byteLength
  const sent = { ...meta, idx, chunkSize, chunkChecksum: await sha256Hex(body), ...change }
  return callHub(path, { method: 'POST', jar, body, headers: { [SYNC_META_HEADER]: JSON.stringify(sent) } })
}

/** Sends every chunk; the answer to the last one. */
async function sendAll(upload: Upload): Promise<Response> {
  for (let idx = 0; idx < upload.rows.length - 1; idx++) {
    const response = await sendChunk(upload, idx)
    expect(response.status, `chunk ${idx}`).toBe(202)
    expect(await response.json()).toEqual({ received: idx })
  }
  return sendChunk(upload, upload.rows.length - 1)
}

async function expectRefused(response: Response, status: number, code: string): Promise<void> {
  expect(await errorCode(response)).toBe(code)
  expect(response.status, code).toBe(status)
}

const stored = async () => ({
  snapshots: await db.select().from(syncSnapshots).orderBy(syncSnapshots.id),
  chunks: await db.select().from(syncChunks).orderBy(syncChunks.snapshotId, syncChunks.idx),
})
const list = async () =>
  PageSnapshotsSchema.parse(await (await callHub('/api/pages/so-tay/snapshots', { jar })).json()).snapshots

describe('a copy from a backup', () => {
  it('becomes the current one, byte for byte, for the devices, the list and the next backup', async () => {
    const inUse = await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(3), { backedUpAt: at(4) })
    const [before] = (await stored()).snapshots
    const payload = payloadOf(600_000, 'từ bản sao lưu')
    const start = Date.now()

    const response = await sendAll(await prepare(payload, { baseVersion: inUse }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ received: 2 })
    const snapshots = await list()
    expect(snapshots.map(({ id, current }) => [id === inUse, current])).toEqual([
      [false, true],
      [true, false],
    ])
    expect(snapshots[0]).toMatchObject({ checksum: await sha256Hex(payload), device: '00000000', backedUp: false })
    const id = snapshots[0]?.id ?? 0

    // As the gate hands it to a device.
    const page = await readSnapshots(env.DB, 'so-tay')
    expect(page?.complete[0]).toMatchObject({ id, baseVersion: inUse, deviceId: IMPORT_DEVICE_ID, edited: 1 })
    const chunks: (string | null)[] = []
    for (const idx of rowsOf(payload).keys()) chunks.push(await readChunk(env.DB, 'so-tay', id, idx))
    expect(chunks.length).toBeGreaterThan(2)
    expect(chunks.join('') === payload).toBe(true)
    // As if it had been edited now.
    expect(page?.complete[0]?.createdAt).toBeGreaterThanOrEqual(start)
    expect(page?.complete[0]?.createdAt).toBeLessThanOrEqual(Date.now())

    expect((await stored()).snapshots[0]).toEqual(before)
    expect((await nextBackupJob(db, Date.now()))?.snapshot.id).toBe(id)
  })

  it('goes above a copy in use whose time is ahead of the hub', async () => {
    const ahead = new Date(Date.now() + HOUR_MS)
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(2), { createdAt: ahead })
    expect((await sendAll(await prepare(payloadOf(100, 'sao lưu')))).status).toBe(200)
    expect((await list())[0]).toMatchObject({
      device: '00000000',
      createdAt: new Date(ahead.getTime() + 1).toISOString(),
    })
  })

  it('gets its device, its time and its rank from the hub, whatever the request says', async () => {
    const change = { deviceId: '7f3b21aa-1b2c-4d3e-8f4a-5b6c7d8e9f00', createdAt: 1, edited: false }
    expect((await sendAll(await prepare(payloadOf(100), change))).status).toBe(200)
    const [row] = (await stored()).snapshots
    expect(row).toMatchObject({ deviceId: IMPORT_DEVICE_ID, edited: true })
    expect(row?.createdAt.getTime()).toBeGreaterThan(at(0).getTime())
  })

  it('that is interrupted leaves the data as it was, and the purge deletes what arrived', async () => {
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(3))
    const before = await stored()
    const listed = await list()
    const upload = await prepare(payloadOf(600_000, 'sao lưu'))
    expect(upload.rows).toHaveLength(3)
    for (const idx of [0, 1]) expect((await sendChunk(upload, idx)).status).toBe(202)

    expect(await list()).toEqual(listed)
    expect((await readSnapshots(env.DB, 'so-tay'))?.complete).toHaveLength(1)
    expect((await stored()).chunks).toHaveLength(3)

    await purgeExpired(db, Date.now() + HOUR_MS + 60_000)
    expect(await stored()).toEqual(before)
    await expectRefused(await sendChunk(upload, 2), 409, 'unknown_upload')
    expect(await stored()).toEqual(before)
  })

  it('can go on after an interruption, and a last chunk sent again changes nothing but says so', async () => {
    const payload = payloadOf(600_000)
    const upload = await prepare(payload)
    for (const idx of [0, 0, 1, 0, 1]) expect((await sendChunk(upload, idx)).status, `chunk ${idx}`).toBe(202)
    const first = await sendChunk(upload, 2)
    const again = await sendChunk(upload, 2)
    expect([first.status, again.status]).toEqual([200, 200])
    expect(await again.json()).toEqual({ received: 2 })
    expect(await list()).toHaveLength(1)
    expect((await stored()).chunks.map(({ data }) => data).join('') === payload).toBe(true)
  })

  it('is refused when a chunk or the whole is not what the browser said, and changes nothing', async () => {
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(3))
    const before = await stored()
    const upload = await prepare(payloadOf(100, 'sao lưu'))
    await expectRefused(await sendChunk(upload, 0, { chunkChecksum: await sha256Hex('khác') }), 400, 'bad_chunk')
    await expectRefused(await sendChunk(upload, 0, { size: Number(upload.meta.size) + 1 }), 400, 'size_mismatch')
    for (const change of [{ upload: 'x' }, { count: 82 }, { idx: 1 }, { checksum: 'x' }, { reset: undefined }]) {
      await expectRefused(await sendChunk(upload, 0, change), 400, 'bad_meta')
    }
    const without = await callHub(IMPORT, { method: 'POST', jar, body: 'x' })
    await expectRefused(without, 400, 'bad_meta')
    await expectRefused(await sendChunk(upload, 0, { size: 20_000_001, count: 81 }), 413, 'too_large')
    expect(await stored()).toEqual(before)
  })

  it('is refused unless the browser left out what the page never uploads', async () => {
    const fingerprint = await setExcluded('so-tay', ['localStorage:pin'])
    const before = await stored()
    await expectRefused(await sendChunk(await prepare(payloadOf(100)), 0), 412, 'exclude_changed')
    const other = await excludeFingerprint(['localStorage:ma-pin'])
    await expectRefused(await sendChunk(await prepare(payloadOf(100), { exclude: other }), 0), 412, 'exclude_changed')
    expect(await stored()).toEqual(before)
    expect((await sendAll(await prepare(payloadOf(100), { exclude: fingerprint }))).status).toBe(200)
  })

  it('is refused when the page was removed or given away since the owner agreed', async () => {
    await setNote(`${SYNC_RESET_PREFIX}so-tay`, '7')
    const upload = await prepare(payloadOf(100), { reset: 6 })
    await expectRefused(await sendChunk(upload, 0), 409, 'page_reset')
    expect((await stored()).snapshots).toEqual([])
    expect((await sendAll(await prepare(payloadOf(100), { reset: 7 }))).status).toBe(200)
  })

  it('cannot go on with the upload of another page', async () => {
    await seedPage(db, 'ghi-chu', { sync: true })
    await setExcluded('ghi-chu', [])
    const upload = await prepare(payloadOf(600_000))
    expect((await sendChunk(upload, 0)).status).toBe(202)
    const response = await sendChunk(upload, 1, {}, '/api/pages/ghi-chu/snapshots/import')
    await expectRefused(response, 409, 'unknown_upload')
    expect((await stored()).chunks).toHaveLength(1)
  })
})

describe('the limits all data sync shares', () => {
  it('stop an import when the chunks of the day are used up', async () => {
    const now = Date.now()
    const day = new Date(now - (now % (24 * HOUR_MS)))
    await db.insert(rateLimits).values({ key: 'sync:day', windowStart: day, count: MAX_CHUNKS_PER_DAY })
    const response = await sendChunk(await prepare(payloadOf(100)), 0)
    const seconds = Number(response.headers.get('Retry-After'))
    expect(seconds).toBeGreaterThan(0)
    expect(seconds).toBeLessThanOrEqual(24 * 60 * 60)
    await expectRefused(response, 429, 'daily_limit')
    expect((await stored()).snapshots).toEqual([])
  })

  it('count what an import stores', async () => {
    await sendAll(await prepare(payloadOf(600_000)))
    expect((await db.select().from(rateLimits)).find(({ key }) => key === 'sync:day')?.count).toBe(3)
  })

  it('stop an import when the data of all pages is full, and delete nothing for it', async () => {
    for (let i = 0; i < 15; i++) await addSnapshot(db, `trang-${i}`, payloadOf(100), at(1), { size: 20_000_000 })
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(3))
    const before = await stored()
    await expectRefused(await sendChunk(await prepare(payloadOf(100, 'sao lưu')), 0), 507, 'no_space')
    expect(await stored()).toEqual(before)
  })

  it('make room among the older copies of the page, never the one in use', async () => {
    const inUse = await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(5), { size: 20_000_000 })
    const older = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(1), { size: 20_000_000 })
    const oldest = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ nhất'), at(0), { size: 19_999_999 })
    expect((await sendAll(await prepare(payloadOf(100, 'sao lưu')))).status).toBe(200)
    const kept = (await list()).map(({ id }) => id)
    expect(kept).toContain(inUse)
    expect(kept.filter((id) => id === older || id === oldest)).toHaveLength(1)
  })
})

describe('which pages take one', () => {
  const rules = () => callHub(IMPORT, { jar })

  it('says what the browser has to leave out and whose page it is', async () => {
    expect(await (await rules()).json()).toEqual({ excluded: [], reset: 0, customer: 'Khách A' })
    await setExcluded('so-tay', ['indexedDB:khoa', 'localStorage:pin'])
    await setNote(`${SYNC_RESET_PREFIX}so-tay`, '7')
    await db.update(pages).set({ customer: null })
    expect(SnapshotImportRulesSchema.parse(await (await rules()).json())).toEqual({
      excluded: ['indexedDB:khoa', 'localStorage:pin'],
      reset: 7,
      customer: null,
    })
  })

  it.each<[string, () => Promise<unknown>, number, string]>([
    ['is not in the catalog', () => db.delete(pages), 404, 'page_not_found'],
    ['does not sync', () => db.update(pages).set({ sync: false }), 409, 'sync_off'],
    ['was taken down', () => db.insert(pageAccess).values({ slug: 'so-tay', visibility: 'gone' }), 409, 'page_gone'],
    ['has no note of what it never uploads', () => db.delete(kvCache), 409, 'exclusions_unknown'],
    ['has a note that nobody can read', () => setNote(`${SYNC_EXCLUDE_PREFIX}so-tay`, '{'), 409, 'exclusions_unknown'],
  ])('refuses a page that %s', async (_name, change, status, code) => {
    await change()
    await expectRefused(await rules(), status, code)
    await expectRefused(await sendChunk(await prepare(payloadOf(100)), 0), status, code)
    expect((await stored()).snapshots).toEqual([])
  })

  it.each<[string, () => Promise<unknown>, number, string]>([
    ['stops syncing', () => db.update(pages).set({ sync: false }), 1, 'sync_off'],
    ['is taken down', () => db.insert(pageAccess).values({ slug: 'so-tay', visibility: 'gone' }), 2, 'page_gone'],
  ])('does not complete a copy when the page %s meanwhile', async (_name, change, idx, code) => {
    const upload = await prepare(payloadOf(600_000))
    for (let i = 0; i < idx; i++) expect((await sendChunk(upload, i)).status).toBe(202)
    await change()
    await expectRefused(await sendChunk(upload, idx), 409, code)
    expect((await stored()).snapshots.filter((row) => row.completedAt !== null)).toEqual([])
  })

  it('only for the signed-in owner, from the hub itself', async () => {
    const { rows, meta } = await prepare(payloadOf(100))
    const chunk = { chunkSize: meta.size, chunkChecksum: meta.checksum, idx: 0 }
    const headers = { [SYNC_META_HEADER]: JSON.stringify({ ...meta, ...chunk }) }
    const post = { method: 'POST', body: rows[0], headers }
    const token = await issueToken(db, [...API_TOKEN_SCOPES])
    const withoutOrigin = hubRequest(IMPORT, { ...post, jar })
    withoutOrigin.headers.delete('Origin')
    const fromPage = { ...headers, Origin: 'https://so-tay.pages.test' }

    await expectRefused(await callHub(IMPORT), 401, 'unauthorized')
    await expectRefused(await callHub(IMPORT, post), 401, 'unauthorized')
    await expectRefused(await callHub(IMPORT, { token }), 403, 'token_not_allowed')
    await expectRefused(await callHub(IMPORT, { ...post, token }), 403, 'token_not_allowed')
    await expectRefused(await callHub(IMPORT, { ...post, token, jar }), 403, 'token_not_allowed')
    await expectRefused(await worker(withoutOrigin), 403, 'forbidden_origin')
    await expectRefused(await callHub(IMPORT, { ...post, jar, headers: fromPage }), 403, 'forbidden_origin')
    expect((await stored()).snapshots).toEqual([])
    expect((await callHub(IMPORT, { ...post, jar })).status).toBe(200)
  })
})
