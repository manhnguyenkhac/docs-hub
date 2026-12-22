// Snapshots on their way into D1 and how long they stay there (docs/PLAN.md T5.2).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '../client/payload.ts'
import {
  SYNC_CHUNK_MAX_BYTES,
  SYNC_KEEP_SNAPSHOTS,
  SYNC_MAX_CHUNKS,
  SYNC_MAX_PAYLOAD_BYTES,
  type SyncSnapshotInfo,
  type SyncUploadMeta,
} from '../sync-protocol.ts'
import { MAX_DENIED_PER_MINUTE } from './access-log.ts'
import { PAGE_LIMIT } from './login.ts'
import {
  ABANDONED_AFTER_MS,
  MAX_CHUNKS_PER_DAY,
  MAX_UNFINISHED,
  PAGE_BUDGET_BYTES,
  RESERVED_CHUNKS,
  SMALL_UPLOAD_CHUNKS,
  TOTAL_BUDGET_BYTES,
} from './sync-store.ts'
import { clearDatabase, cookieFor, env, failingDatabase, SLUG, send } from './test/harness.ts'
import * as sync from './test/sync.ts'
import {
  addPage,
  chunkOwners,
  DEVICE,
  FROM_PAGE,
  prepare,
  rows,
  seed,
  setBackup,
  setExclude,
  setReset,
  snapshotIds,
  type Upload,
} from './test/sync.ts'

const NOW = 1_900_000_000_000
let owner: string

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await clearDatabase()
  await addPage(SLUG)
  owner = await cookieFor('owner', { expiresAt: NOW + 600_000 })
})
afterEach(() => {
  vi.restoreAllMocks()
})

interface Answer {
  status: number
  body: { v: 1; id: number; previous: SyncSnapshotInfo | null }
}

const answerOf = async (response: Response): Promise<Answer> => ({
  status: response.status,
  body: await response.json(),
})
const sendChunk = async (upload: Upload, idx: number, change = {}, body?: BodyInit) =>
  answerOf(await sync.sendChunk(upload, idx, { cookie: owner, ...(body === undefined ? {} : { body }) }, change))

/** Uploads `text` whole and returns the last answer. */
async function push(text: string, change: Partial<SyncUploadMeta> = {}): Promise<Answer> {
  return sendChunk(await prepare(text, change), 0)
}

const state = async () => {
  const response = await send(sync.STATE, { cookie: owner, headers: FROM_PAGE })
  return response.json<{ latest: SyncSnapshotInfo | null; history: SyncSnapshotInfo[]; reset: number }>()
}
const textOf = async (id: number) =>
  (await rows<{ data: string }>(`SELECT data FROM sync_chunks WHERE snapshot_id = ${id} ORDER BY idx`))
    .map(({ data }) => data)
    .join('')

describe('a chunk', () => {
  it.each([
    ['another version', { v: 2 }],
    ['an upload id that is no UUID', { upload: 'x' }],
    ['an index out of range', { idx: 1 }],
    ['a negative index', { idx: -1 }],
    ['a fractional index', { idx: 0.5 }],
    ['no chunks', { count: 0 }],
    ['more chunks than the protocol allows', { count: SYNC_MAX_CHUNKS + 1 }],
    ['a size of 0', { size: 0 }],
    ['a chunk larger than the whole', { size: 2 }],
    ['a checksum in capitals', { checksum: 'A'.repeat(64) }],
    ['a short chunk checksum', { chunkChecksum: 'a'.repeat(63) }],
    ['a device id that is no UUID', { deviceId: 'phone' }],
    ['base version 0', { baseVersion: 0 }],
    ['no base version', { baseVersion: undefined }],
    ['a time that is no number', { createdAt: '1' }],
    ['an unknown reason', { reason: 'x' }],
    ['no word on who changed the data', { edited: undefined }],
    ['a number for who changed the data', { edited: 1 }],
    ['no reset marker', { reset: undefined }],
    ['a negative reset marker', { reset: -1 }],
  ])('is refused when its metadata has %s', async (_name, change) => {
    expect(await sendChunk(await prepare('{"a":1}'), 0, change)).toEqual({
      status: 400,
      body: { v: 1, error: 'bad_meta' },
    })
    expect(await snapshotIds()).toEqual([])
  })

  it.each([undefined, '', '{', 'null', '[]'])('is refused with the metadata header "%s"', async (header) => {
    const headers = { ...FROM_PAGE, ...(header === undefined ? {} : { 'X-Docs-Hub-Sync-Meta': header }) }
    const response = await send(sync.SNAPSHOT, { method: 'POST', cookie: owner, headers, body: 'x' })
    expect(response.status).toBe(400)
  })

  it('is refused when it or the whole payload is larger than the protocol allows', async () => {
    const upload = await prepare('{"a":1}')
    const size = SYNC_MAX_PAYLOAD_BYTES
    expect((await sendChunk(upload, 0, { size, chunkSize: SYNC_CHUNK_MAX_BYTES + 1 })).status).toBe(413)
    expect((await sendChunk(upload, 0, { size: size + 1, count: SYNC_MAX_CHUNKS })).status).toBe(413)
    expect(await snapshotIds()).toEqual([])
  })

  it('is refused when the body is not what the metadata says', async () => {
    const upload = await prepare('{"a":1}')
    const invalid = new Uint8Array([0x22, 0xc3, 0x22])
    const longer = new TextEncoder().encode('{"a":1}x')
    for (const answer of [
      await sendChunk(upload, 0, {}, '{"a":2}'),
      await sendChunk(upload, 0, {}, '{"a":1}x'),
      await sendChunk(upload, 0, {}, '{"a":1'),
      await sendChunk(upload, 0, {}, ''),
      await sendChunk(upload, 0, { chunkSize: 3, chunkChecksum: await sha256Hex(invalid) }, invalid),
      await sendChunk(upload, 0, { chunkChecksum: await sha256Hex(longer) }, longer),
    ]) {
      expect(answer).toEqual({ status: 400, body: { v: 1, error: 'bad_chunk' } })
    }
    expect(await snapshotIds()).toEqual([])
  })

  it('has to come in order', async () => {
    const upload = await prepare('abcdef', {}, 3)
    expect((await sendChunk(upload, 1)).status).toBe(409)
    expect(await snapshotIds()).toEqual([])
    expect(await sendChunk(upload, 0)).toEqual({ status: 202, body: { v: 1, received: 0 } })
    const four = await prepare('abcdefgh', {}, 4)
    await sendChunk(four, 0)
    expect((await sendChunk(four, 2)).status).toBe(409)
    expect((await sendChunk(four, 1)).status).toBe(202)
  })

  it('can be sent again and counts once', async () => {
    const upload = await prepare('abcdef', {}, 3)
    for (const idx of [0, 0, 1, 0, 1]) expect((await sendChunk(upload, idx)).status, `chunk ${idx}`).toBe(202)
    const { status, body } = await sendChunk(upload, 2)
    expect(status).toBe(201)
    expect(await textOf(body.id)).toBe('abcdef')

    // The answer to the last chunk got lost: the gate says the snapshot is there and changes nothing.
    expect(await sendChunk(upload, 2)).toEqual({ status: 200, body: { v: 1, id: body.id, duplicate: true } })
    const newer = await push('khác', { createdAt: NOW - 1 })
    at(1)
    const newest = await push('khác nữa', { createdAt: NOW + 1 })
    expect(newer.status).toBe(201)
    expect(await sendChunk(upload, 2)).toMatchObject({
      status: 201,
      body: { id: body.id, previous: { id: newest.body.id } },
    })
    expect((await sendChunk(upload, 0)).status).toBe(202)
    expect(await snapshotIds()).toEqual([body.id, newer.body.id, newest.body.id])
    expect(await textOf(body.id)).toBe('abcdef')
  })

  it('sent again writes nothing, and other bytes at its place are refused', async () => {
    const upload = await prepare('abcdef', {}, 3)
    expect((await sendChunk(upload, 0)).status).toBe(202)
    const { db, written } = countingWrites()
    const again = await sync.sendChunk(upload, 0, { cookie: owner, env: { DB: db } })
    expect(await answerOf(again)).toEqual({ status: 202, body: { v: 1, received: 0 } })
    expect(written()).toBe(0)
    const other = { ...upload, chunks: [new Uint8Array(new TextEncoder().encode('xy')), ...upload.chunks.slice(1)] }
    expect(await sendChunk(other, 0)).toEqual({ status: 409, body: { v: 1, error: 'other_chunk' } })
    expect((await sendChunk(upload, 1)).status).toBe(202)
    const { status, body } = await sendChunk(upload, 2)
    expect(status).toBe(201)
    expect(await textOf(body.id)).toBe('abcdef')
  })

  it('cannot change what its upload has declared', async () => {
    const upload = await prepare('abcdef', {}, 3)
    await sendChunk(upload, 0)
    for (const change of [
      { size: 7 },
      { count: 4 },
      { checksum: 'b'.repeat(64) },
      { deviceId: DEVICE.replace('1', '2') },
      { baseVersion: 9 },
    ]) {
      expect((await sendChunk(upload, 1, change)).status, JSON.stringify(change)).toBe(400)
    }
    expect((await sendChunk(upload, 1)).status).toBe(202)
  })
})

describe('an upload', () => {
  it('of another page cannot be continued or touched', async () => {
    const upload = await prepare('abcdef', {}, 2)
    await sendChunk(upload, 0)
    await env.DB.prepare("UPDATE sync_snapshots SET slug = 'trang-khac'").run()
    const [other] = await snapshotIds()

    expect((await sendChunk(upload, 1)).status).toBe(409)
    expect(await textOf(other as number)).toBe('abc')
    // From the start, the same id is simply a new upload of this page.
    expect((await sendChunk(upload, 0)).status).toBe(202)
    const { status, body } = await sendChunk(upload, 1)
    expect(status).toBe(201)
    expect(await textOf(body.id)).toBe('abcdef')
    expect(await textOf(other as number)).toBe('abc')
  })

  it('is not mixed with another one that runs at the same time', async () => {
    const one = await prepare('abcdef', {}, 3)
    const two = await prepare('uvwxyz', { createdAt: NOW - 1 }, 3)
    for (const idx of [0, 1]) for (const upload of [one, two]) await sendChunk(upload, idx)
    const second = await sendChunk(two, 2)
    const first = await sendChunk(one, 2)
    expect(await textOf(first.body.id)).toBe('abcdef')
    expect(await textOf(second.body.id)).toBe('uvwxyz')
    expect((await state()).history.map(({ id }) => id)).toEqual([first.body.id, second.body.id])
  })

  it('cannot be changed by a chunk that arrives while it is being completed', async () => {
    const upload = await prepare('abcdef', {}, 2)
    await sendChunk(upload, 0)
    const raced = beforeStoring(async () => {
      expect((await sendChunk(upload, 1)).status).toBe(201)
    })
    const late = new TextEncoder().encode('xyz')
    const visitor = { cookie: owner, env: { DB: raced }, body: late }
    const response = await sync.sendChunk(upload, 0, visitor, { chunkChecksum: await sha256Hex(late) })
    expect(response.status).toBe(409)
    expect(await textOf((await snapshotIds())[0] as number)).toBe('abcdef')
  })

  it('is not listed before its last chunk', async () => {
    await sendChunk(await prepare('abcdef', {}, 2), 0)
    expect(await snapshotIds()).toHaveLength(1)
    expect(await state()).toMatchObject({ latest: null, history: [] })
  })

  it('of the same data as the latest snapshot stores nothing', async () => {
    const { id } = (await push('abcdef')).body
    const again = await prepare('abcdef', {}, 2)
    expect(await sendChunk(again, 0)).toEqual({ status: 202, body: { v: 1, received: 0 } })
    expect(await sendChunk(again, 1)).toEqual({ status: 200, body: { v: 1, id, duplicate: true } })
    expect(await snapshotIds()).toEqual([id])
  })

  it('of the same data marks the latest snapshot when the owner has changed something, and only then', async () => {
    const marks = () => rows('SELECT created_at AS createdAt, edited FROM sync_snapshots')
    const { id } = (await push('abc', { createdAt: NOW - 5000 })).body
    const again = { status: 200, body: { v: 1, id, duplicate: true } }
    expect(await push('abc', { createdAt: NOW - 3000 })).toEqual(again)
    expect(await marks()).toEqual([{ createdAt: NOW - 5000, edited: 0 }])
    expect(await push('abc', { createdAt: NOW - 3000, edited: true })).toEqual(again)
    expect(await marks()).toEqual([{ createdAt: NOW - 3000, edited: 1 }])
    // Nothing takes the mark or the time back, and the gate's clock is the limit as for any upload.
    await push('abc', { createdAt: NOW - 4000, edited: true })
    await push('abc', { createdAt: NOW - 2000 })
    expect(await marks()).toEqual([{ createdAt: NOW - 3000, edited: 1 }])
    await push('abc', { createdAt: NOW + 9000, edited: true })
    expect(await marks()).toEqual([{ createdAt: NOW, edited: 1 }])
    // For the hub, the data reached the gate again: it is an edit, not an older copy chosen again.
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 60_000)
    await push('abc', { createdAt: NOW + 50_000, edited: true })
    expect(await rows('SELECT created_at AS createdAt, completed_at AS completedAt FROM sync_snapshots')).toEqual([
      { createdAt: NOW + 50_000, completedAt: NOW + 60_000 },
    ])
  })

  it('marks it also when the same data was completed while it was on its way', async () => {
    const [one, two] = [await prepare('abcdef', { edited: true }, 2), await prepare('abcdef', {}, 2)]
    await sendChunk(one, 0)
    await sendChunk(two, 0)
    const { id } = (await sendChunk(two, 1)).body
    expect((await sendChunk(one, 1)).body.id).toBe(id)
    expect(await rows('SELECT id, edited FROM sync_snapshots')).toEqual([{ id, edited: 1 }])
  })

  it('is dropped when the same data was completed meanwhile', async () => {
    const [one, two] = [await prepare('abcdef', {}, 2), await prepare('abcdef', {}, 2)]
    await sendChunk(one, 0)
    await sendChunk(two, 0)
    const { id } = (await sendChunk(two, 1)).body
    expect(await sendChunk(one, 1)).toEqual({ status: 200, body: { v: 1, id, duplicate: true } })
    expect(await snapshotIds()).toEqual([id])
    expect(await chunkOwners()).toEqual([id])
  })

  it('that goes back to an older state is a new snapshot', async () => {
    await push('một', { createdAt: NOW - 3 })
    await push('hai', { createdAt: NOW - 2 })
    expect((await push('một', { createdAt: NOW - 1 })).status).toBe(201)
    expect((await state()).history).toHaveLength(3)
  })

  it('cannot hold more or fewer bytes than it declared, and is deleted at its end', async () => {
    const more = await prepare('abcdef', { size: 5 }, 3)
    await sendChunk(more, 0)
    await sendChunk(more, 1)
    expect((await sendChunk(more, 2)).status).toBe(409)
    const fewer = await prepare('uvwxyz', { size: 7 }, 3)
    await sendChunk(fewer, 0)
    await sendChunk(fewer, 1)
    expect(await sendChunk(fewer, 2)).toEqual({ status: 400, body: { v: 1, error: 'size_mismatch' } })
    expect(await snapshotIds()).toEqual([])
    expect(await chunkOwners()).toEqual([])
  })

  it('cannot hold more bytes than it declared before its end either', async () => {
    const upload = await prepare('abcdef', { size: 3 }, 3)
    await sendChunk(upload, 0)
    expect((await sendChunk(upload, 1)).status).toBe(409)
    expect(await rows('SELECT idx AS id FROM sync_chunks')).toEqual([{ id: 0 }])
  })

  it('leaves nothing behind when the database fails in the middle', async () => {
    // The statement before it has already run when this one fails, so only the transaction can take it back.
    await env.DB.prepare(
      "CREATE TRIGGER fail_chunk BEFORE INSERT ON sync_chunks BEGIN SELECT RAISE(ABORT, 'full'); END",
    ).run()
    try {
      const response = await sync.sendChunk(await prepare('abcdef'), 0, { cookie: owner })
      expect(response.status).toBe(503)
      expect(await snapshotIds()).toEqual([])
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_chunk').run()
    }
  })

  it('is refused when what is stored cannot be read', async () => {
    const broken = { DB: failingDatabase(/FROM sync_snapshots/) }
    const response = await sync.sendChunk(await prepare('abcdef'), 0, { cookie: owner, env: broken })
    expect(response.status).toBe(503)
  })
})

function at(ms: number): void {
  vi.mocked(Date.now).mockReturnValue(NOW + ms)
}

describe('the latest snapshot', () => {
  it('is the one with the newest change, not the one that arrived last', async () => {
    const winner = await push('mới', { createdAt: NOW - 1000 })
    const loser = await push('cũ', { createdAt: NOW - 5000, reason: 'archive' })
    expect(loser.body.previous?.id).toBe(winner.body.id)
    const { latest, history } = await state()
    expect(latest?.id).toBe(winner.body.id)
    expect(history.map(({ id, createdAt }) => [id, createdAt])).toEqual([
      [winner.body.id, NOW - 1000],
      [loser.body.id, NOW - 5000],
    ])
  })

  it('cannot come from the future: a device clock that is ahead counts as the gate’s', async () => {
    await push('nhanh', { createdAt: NOW + 86_400_000 })
    expect((await state()).latest?.createdAt).toBe(NOW)
    at(5000)
    const { id } = (await push('sau', { createdAt: NOW + 5000 })).body
    expect((await state()).latest).toMatchObject({ id, createdAt: NOW + 5000 })
  })

  it('gives way to an upload based on it when this gate’s clock is behind', async () => {
    await seed(1, { createdAt: NOW + 40 })
    const { status, body } = await push('tiếp', { createdAt: NOW + 900, baseVersion: 1 })
    expect([status, body.previous?.id]).toEqual([201, 1])
    expect((await state()).latest).toMatchObject({ id: body.id, createdAt: NOW + 41 })
  })

  it('made the latest again in the hub gives way only to a change made after that, also one based on it (D-70)', async () => {
    const first = (await push('một', { createdAt: NOW - 9000 })).body.id
    await push('hai', { createdAt: NOW - 8000, baseVersion: first })
    // The owner makes the first one the latest again.
    await env.DB.prepare('UPDATE sync_snapshots SET created_at = ? WHERE id = ?')
      .bind(NOW - 100, first)
      .run()
    const before = (await push('sửa trước khi dùng lại', { createdAt: NOW - 5000, baseVersion: first })).body
    expect(before.previous?.id).toBe(first)
    expect((await state()).latest?.id).toBe(first)
    const { id } = (await push('sửa sau khi dùng lại', { createdAt: NOW - 50, baseVersion: first })).body
    const { latest, history } = await state()
    expect(latest).toMatchObject({ id, createdAt: NOW - 50 })
    expect(history.find((s) => s.id === before.id)?.createdAt).toBe(NOW - 5000)
  })

  it('stays above a losing upload when this gate’s clock is behind', async () => {
    await seed(1, { createdAt: NOW + 40 })
    const { id } = (await push('thua', { createdAt: NOW + 39, reason: 'archive' })).body
    const { latest, history } = await state()
    expect(latest?.id).toBe(1)
    expect(history[1]).toMatchObject({ id, createdAt: NOW + 39 })
  })

  it('moves on with each of two uploads that finish together', async () => {
    const uploads = [await prepare('một', { createdAt: NOW + 7 }), await prepare('hai', { createdAt: NOW + 8 })]
    const answers = await Promise.all(uploads.map((upload) => sendChunk(upload, 0)))
    const [first, second] = answers.map(({ body }) => body).sort((a, b) => (a.previous ? 1 : 0) - (b.previous ? 1 : 0))
    expect(first?.previous).toBeNull()
    expect(second?.previous?.id).toBe(first?.id)
    expect((await state()).latest).toMatchObject({ id: second?.id, createdAt: NOW + 1 })
  })
})

/** The real database, where `work` happens after an upload has read what is stored and before it is stored itself. */
/** The database, counting the rows written by its batches: data sync writes in batches only. */
function countingWrites(): { db: D1Database; written: () => number } {
  let written = 0
  const db = new Proxy(env.DB, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (property !== 'batch') return typeof value === 'function' ? value.bind(target) : value
      return async (statements: D1PreparedStatement[]) => {
        const results = await target.batch(statements)
        for (const { meta } of results) written += meta.rows_written
        return results
      }
    },
  })
  return { db, written: () => written }
}

function beforeStoring(work: () => Promise<void>): D1Database {
  let batches = 0
  return new Proxy(env.DB, {
    get(db, property) {
      const value = Reflect.get(db, property, db)
      if (property !== 'batch') return typeof value === 'function' ? value.bind(db) : value
      return async (statements: D1PreparedStatement[]) => {
        if (++batches === 2) await work()
        return db.batch(statements)
      }
    },
  })
}

describe('a page that was reset', () => {
  it('takes nothing from a device that has not heard of it', async () => {
    await setReset(SLUG, 50)
    for (const change of [{ baseVersion: 50 }, { baseVersion: null }, { baseVersion: 12, reset: 49 }]) {
      expect(await push('của khách trước', change)).toEqual({ status: 409, body: { v: 1, error: 'page_reset' } })
    }
    expect(await snapshotIds()).toEqual([])
    expect((await push('của khách này', { reset: 50 })).status).toBe(201)
  })

  it('takes nothing that was on its way when it happened', async () => {
    const DB = beforeStoring(() => setReset(SLUG, 50))
    const response = await sync.sendChunk(await prepare('của khách trước'), 0, { cookie: owner, env: { DB } })
    expect(response.status).toBe(503)
    expect(await snapshotIds()).toEqual([])
  })

  it('says so in its state, each page for itself', async () => {
    await addPage('trang-khac')
    const resetOf = async () => (await state()).reset
    expect(await resetOf()).toBe(0)
    await setReset('trang-khac', 7)
    expect(await resetOf()).toBe(0)
    await setReset(SLUG, 50)
    expect(await resetOf()).toBe(50)
  })
})

describe('a page with a list of what is never uploaded', () => {
  const refusal = { status: 412, body: { v: 1, error: 'exclude_changed' } }

  it('takes nothing from a page that goes by another list, whichever of them is newer', async () => {
    const old = await setExclude(SLUG, { localStorage: ['pin'] })
    expect((await push('{"a":1}', { exclude: old })).status).toBe(201)
    expect(await push('{"pin":1}')).toEqual(refusal)
    const current = await setExclude(SLUG, { localStorage: ['pin'], indexedDB: ['mật'] })
    expect(await push('{"a":2}', { exclude: old })).toEqual(refusal)
    expect((await push('{"a":2}', { exclude: current })).status).toBe(201)
    // Emptied again; and a page that was deployed with a list the hub has not seen yet.
    await setExclude(SLUG, {})
    expect(await push('{"a":3}', { exclude: current })).toEqual(refusal)
    expect((await push('{"a":3}')).status).toBe(201)
    await addPage('trang-khac')
    await setExclude('trang-khac', { localStorage: ['pin'] })
    expect((await push('{"a":4}')).status).toBe(201)
  })

  it('takes nothing from a page whose page.json has lost a name, until the name is back or goes for good', async () => {
    const list = { localStorage: ['pin'] }
    const exclude = await setExclude(SLUG, list)
    // As apps/hub/worker/catalog/sync-exclude.ts leaves it: deployed without the list, the page sends no mark.
    const names = ['localStorage:pin']
    await setExclude(SLUG, JSON.stringify({ names, fingerprint: exclude, missing: names }))
    expect(await push('{"pin":1}')).toEqual(refusal)
    expect(await snapshotIds()).toEqual([])
    expect((await push('{"a":1}', { exclude: await setExclude(SLUG, list) })).status).toBe(201)
    await setExclude(SLUG, {})
    expect((await push('{"pin":1}')).status).toBe(201)
  })

  it('takes no further chunk of an upload that began before the list changed', async () => {
    const upload = await prepare('ab', {}, 2)
    expect((await sendChunk(upload, 0)).status).toBe(202)
    await setExclude(SLUG, { localStorage: ['pin'] })
    expect(await sendChunk(upload, 1)).toEqual(refusal)
  })

  it('takes nothing that was on its way when the list changed', async () => {
    const DB = beforeStoring(async () => {
      await setExclude(SLUG, { localStorage: ['pin'] })
    })
    const response = await sync.sendChunk(await prepare('{"pin":1}'), 0, { cookie: owner, env: { DB } })
    expect(response.status).toBe(503)
    expect(await snapshotIds()).toEqual([])
  })

  it('takes nothing without a word of the hub: an emptied cache does not mean that there is no list', async () => {
    const exclude = await setExclude(SLUG, { localStorage: ['pin'] })
    await env.DB.prepare('DELETE FROM kv_cache').run()
    // From before the list, or without one; and with it.
    expect(await push('{"pin":1}')).toEqual(refusal)
    expect(await push('{"a":1}', { exclude })).toEqual(refusal)
    expect(await snapshotIds()).toEqual([])
    await setExclude(SLUG, {})
    expect((await push('{"a":1}')).status).toBe(201)
  })

  it('takes nothing while what the hub has written cannot be read', async () => {
    for (const value of ['', '{', '[]', '{"names":["localStorage:pin"]}', '{"fingerprint":null}']) {
      await setExclude(SLUG, value)
      expect(await push('{"a":1}'), value).toEqual(refusal)
    }
  })

  it('takes no fingerprint that is none', async () => {
    for (const exclude of ['', 'abc', 'A'.repeat(16), 1, null]) {
      const answer = await sendChunk(await prepare('{"a":1}'), 0, { exclude })
      expect(answer, String(exclude)).toEqual({ status: 400, body: { v: 1, error: 'bad_meta' } })
    }
  })
})

describe('what is kept', () => {
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

  it('is 30 snapshots: the 31st pushes out the oldest one with its chunks', async () => {
    for (const id of range(1, SYNC_KEEP_SNAPSHOTS)) await seed(id)
    await seed(500, { slug: 'trang-khac' })
    const { id } = (await push('mới nhất')).body
    expect(await snapshotIds()).toEqual([...range(2, 30), 500, id])
    expect(await chunkOwners()).toEqual([...range(2, 30), 500, id])
  })

  it('is 30 newer uploads that all lost, and the older one that won', async () => {
    await seed(1, { createdAt: NOW })
    for (const id of range(2, SYNC_KEEP_SNAPSHOTS)) await seed(id)
    const lost = []
    for (const index of [1, 2])
      lost.push((await push(`thua ${index}`, { createdAt: index, reason: 'archive' })).body.id)
    const kept = [1, ...range(3, 30), ...lost]
    expect(kept).toHaveLength(SYNC_KEEP_SNAPSHOTS + 1)
    expect(await snapshotIds()).toEqual(kept)
    expect(await chunkOwners()).toEqual(kept)
    const { latest, history } = await state()
    expect(latest?.id).toBe(1)
    expect(history.map(({ id }) => id).sort((a, b) => a - b)).toEqual(kept)
  })

  it('is never at the cost of a change the owner made: what the app writes by itself goes first', async () => {
    await push('gốc', { createdAt: NOW - 9000 })
    const lost = (await push('thua', { createdAt: NOW - 10_000, edited: true, reason: 'archive' })).body.id
    for (let index = 1; index <= 40; index++) {
      const { status } = await push(`tự lưu ${index}`, { createdAt: NOW - 9000 + index })
      expect(status).toBe(201)
    }
    const { history } = await state()
    expect(history).toHaveLength(SYNC_KEEP_SNAPSHOTS)
    expect(history.map(({ id }) => id)).toContain(lost)
    const response = await send(`${sync.SNAPSHOT}?id=${lost}&idx=0`, { cookie: owner, headers: FROM_PAGE })
    expect([response.status, await response.text()]).toEqual([200, 'thua'])
    // 42 uploads: on a busy machine they take longer than the usual limit, and would go on into the next test.
  }, 60_000)

  it('is the newest changes by the owner once there are more than 30, the one just stored and the latest', async () => {
    for (const id of range(1, 35)) await seed(id, { edited: true })
    await seed(36, { createdAt: NOW })
    const { id } = (await push('thua', { createdAt: 1 })).body
    // The latest has no change by the owner in it: it is one of the newest few such, which keep their place.
    expect(await snapshotIds()).toEqual([...range(8, 35), 36, id])
    expect((await state()).history).toHaveLength(SYNC_KEEP_SNAPSHOTS)
  })

  it('keeps the newest few without a change by the owner, however many have one', async () => {
    for (const id of range(1, SYNC_KEEP_SNAPSHOTS - 1)) await seed(id, { edited: true })
    await seed(40, { createdAt: NOW, edited: true })
    // What the latest was before the owner chose 40 again, say, and then what an app saves by itself.
    const replaced = (await push('vừa bị thay', { createdAt: 5 })).body.id
    const next = (await push('tự lưu', { createdAt: 6 })).body.id
    const kept = [...range(3, SYNC_KEEP_SNAPSHOTS - 1), 40, replaced, next]
    expect(await snapshotIds()).toEqual(kept)
    expect((await state()).history.map(({ id }) => id).sort((a, b) => a - b)).toEqual(kept)
  })

  it('includes the one just stored, even when 30 others overtook it: it takes the place of the oldest', async () => {
    await seed(1, { createdAt: NOW })
    const slow = await prepare('abcdef', { createdAt: 5 }, 2)
    await sendChunk(slow, 0)
    const [, slowId = 0] = await snapshotIds()
    for (const id of range(slowId + 1, slowId + SYNC_KEEP_SNAPSHOTS)) await seed(id)
    expect((await sendChunk(slow, 1)).status).toBe(201)
    expect(await snapshotIds()).toEqual([1, slowId, ...range(slowId + 2, slowId + SYNC_KEEP_SNAPSHOTS)])
  })

  it('fits the page’s budget: the oldest make room, no more than needed, never the latest', async () => {
    const third = PAGE_BUDGET_BYTES / 3
    // The latest change is in the oldest upload.
    await seed(1, { size: third, createdAt: NOW })
    await seed(2, { size: third })
    await seed(3, { size: 5 })
    await seed(4, { size: third - 5 })
    const { status, body } = await push('mới')
    expect(status).toBe(201)
    expect(await snapshotIds()).toEqual([1, 3, 4, body.id])
    expect(await chunkOwners()).toEqual([1, 3, 4, body.id])
  })

  it('fits the page’s budget: what the app wrote by itself makes room before a change the owner made', async () => {
    const part = PAGE_BUDGET_BYTES / 4
    await seed(1, { size: part, edited: true })
    for (const id of [2, 3, 4]) await seed(id, { size: part })
    expect((await push('một')).status).toBe(201)
    expect((await snapshotIds()).slice(0, 3)).toEqual([1, 3, 4])
  })

  it('includes the snapshot being backed up, in addition to the 30, until its backup has ended', async () => {
    for (const id of range(1, SYNC_KEEP_SNAPSHOTS)) await seed(id)
    await setBackup(1)
    const first = (await push('một')).body.id
    const second = (await push('hai', { createdAt: NOW + 1 })).body.id
    expect(await snapshotIds()).toEqual([1, ...range(3, 30), first, second])
    expect(await chunkOwners()).toEqual([1, ...range(3, 30), first, second])
    await setBackup(null)
    const third = (await push('ba', { createdAt: NOW + 2 })).body.id
    expect(await snapshotIds()).toEqual([...range(4, 30), first, second, third])
  })

  it('includes the snapshot being backed up when the page is over its budget: the next oldest goes', async () => {
    await seed(1, { size: 1000 })
    await seed(2, { size: 1000 })
    await seed(3, { size: PAGE_BUDGET_BYTES - 2000 })
    await setBackup(1)
    const { status, body } = await push('mới')
    expect(status).toBe(201)
    expect(await snapshotIds()).toEqual([1, 3, body.id])
  })

  it('has no room for an upload that fits only without the snapshot being backed up', async () => {
    await seed(1, { size: PAGE_BUDGET_BYTES / 2 })
    await seed(2, { size: PAGE_BUDGET_BYTES / 2 })
    await setBackup(1)
    expect((await push('mới')).status).toBe(507)
    expect(await snapshotIds()).toEqual([1, 2])
    expect(await chunkOwners()).toEqual([1, 2])
    await setBackup(null)
    const { status, body } = await push('mới')
    expect(status).toBe(201)
    expect(await snapshotIds()).toEqual([2, body.id])
  })

  it.each(['', '{', '[]', 'null', '{"snapshotId":null}', '{"snapshotId":"x"}'])(
    'has no exception when the backup’s progress is %j',
    async (value) => {
      for (const id of range(1, SYNC_KEEP_SNAPSHOTS)) await seed(id)
      await env.DB.prepare("INSERT INTO kv_cache (key, value) VALUES ('backup:progress', ?)").bind(value).run()
      const { status, body } = await push('mới')
      expect(status).toBe(201)
      expect(await snapshotIds()).toEqual([...range(2, 30), body.id])
    },
  )

  it('includes a snapshot whose backup began while an upload was making room', async () => {
    await seed(1, { size: PAGE_BUDGET_BYTES - 1 })
    await seed(2)
    const raced = beforeStoring(() => setBackup(1))
    const response = await sync.sendChunk(await prepare('mới'), 0, { cookie: owner, env: { DB: raced } })
    expect(response.status).toBe(503)
    expect(await snapshotIds()).toEqual([1, 2])
    expect(await chunkOwners()).toEqual([1, 2])
  })

  it('gives up unfinished uploads before any snapshot, oldest first, when the page is over its budget', async () => {
    const third = PAGE_BUDGET_BYTES / 3
    await seed(1, { size: 1000 })
    await seed(2, { size: third, createdAt: NOW })
    await seed(3, { size: third, unfinished: true })
    await seed(4, { size: third - 1000, unfinished: true })
    const { body } = await push('mới')
    expect(await snapshotIds()).toEqual([1, 2, 4, body.id])
    expect(await chunkOwners()).toEqual([1, 2, 4, body.id])
  })

  it('is at most 10 unfinished uploads, however small: the oldest gives way', async () => {
    for (const id of range(1, MAX_UNFINISHED + 2)) await seed(id, { unfinished: true })
    await sendChunk(await prepare('abcdef', {}, 2), 0)
    const ids = await snapshotIds()
    expect(ids).toHaveLength(MAX_UNFINISHED)
    expect(ids.slice(0, -1)).toEqual(range(4, MAX_UNFINISHED + 2))
  })

  it('is at most 10 unfinished uploads, also when two start together', async () => {
    for (const id of range(1, MAX_UNFINISHED - 1)) await seed(id, { unfinished: true })
    const raced = beforeStoring(() => seed(MAX_UNFINISHED, { unfinished: true }))
    const upload = await prepare('abcdef', {}, 2)
    expect((await sync.sendChunk(upload, 0, { cookie: owner, env: { DB: raced } })).status).toBe(503)
    expect(await snapshotIds()).toEqual(range(1, MAX_UNFINISHED))
    // The next try makes room for itself.
    expect((await sendChunk(upload, 0)).status).toBe(202)
    expect((await snapshotIds()).slice(0, -1)).toEqual(range(2, MAX_UNFINISHED))
  })

  it('loses nothing to an upload that another one beats to the last free bytes', async () => {
    await seed(1)
    await seed(2, { size: PAGE_BUDGET_BYTES - 2 })
    await seed(3)
    // Another page's upload arrives after this one has looked at what is stored, but before it is stored itself.
    const raced = beforeStoring(() => seed(4, { slug: 'trang-khac', size: TOTAL_BUDGET_BYTES - 5 }))
    const response = await sync.sendChunk(await prepare('abcdef'), 0, { cookie: owner, env: { DB: raced } })
    expect(response.status).toBe(503)
    expect(await snapshotIds()).toEqual([1, 2, 3, 4])
    expect(await chunkOwners()).toEqual([1, 2, 3, 4])
  })

  it('includes an upload that was completed while another one was making room', async () => {
    const slow = await prepare('abcdef', { size: 6, createdAt: NOW - 1 }, 2)
    await seed(1, { size: PAGE_BUDGET_BYTES - 6 })
    await sendChunk(slow, 0)
    const raced = beforeStoring(async () => {
      expect((await sendChunk(slow, 1)).status).toBe(201)
    })
    const response = await sync.sendChunk(await prepare('mới'), 0, { cookie: owner, env: { DB: raced } })
    expect(response.status).toBe(503)
    const { latest } = await state()
    expect(await textOf(latest?.id ?? 0)).toBe('abcdef')
  })

  it('fits the budget of all pages: an upload above it is refused, nothing is deleted', async () => {
    await seed(1)
    await seed(2)
    await seed(3, { slug: 'trang-khac', size: TOTAL_BUDGET_BYTES - 5 })
    expect((await push('abcd')).status).toBe(507)
    expect((await push('abc')).status).toBe(201)
    expect((await snapshotIds()).slice(0, 3)).toEqual([1, 2, 3])
  })

  it('fits the budget when uploads start together', async () => {
    await seed(1, { slug: 'trang-khac', size: TOTAL_BUDGET_BYTES - 10 })
    const uploads = await Promise.all(['abcdef', 'ghijkl', 'mnopqr'].map((text) => prepare(text, {}, 2)))
    const answers = await Promise.all(uploads.map((upload) => sendChunk(upload, 0)))
    expect(answers.filter(({ status }) => status === 202)).toHaveLength(1)
    expect(await snapshotIds()).toHaveLength(2)
  })

  it('does not include uploads given up an hour ago, once the page uploads again', async () => {
    const old = NOW - ABANDONED_AFTER_MS
    await seed(1, { unfinished: true, receivedAt: old - 1 })
    await seed(2, { unfinished: true, receivedAt: old })
    await seed(3, { createdAt: old - 1 })
    await seed(4, { slug: 'trang-khac', unfinished: true, receivedAt: old - 1 })
    const { status, body } = await push('mới')
    expect(status).toBe(201)
    expect(await snapshotIds()).toEqual([2, 3, 4, body.id])
    expect(await chunkOwners()).toEqual([2, 3, 4, body.id])
  })
})

describe('the chunks of a day', () => {
  const DAY_MS = 86_400_000
  const today = NOW - (NOW % DAY_MS)
  const setDay = async (count: number, windowStart = today) => {
    await env.DB.prepare("INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES ('sync:day', ?, ?)")
      .bind(windowStart, count)
      .run()
  }
  const day = async () =>
    (
      await rows<{ window_start: number; count: number }>(
        "SELECT window_start, count FROM rate_limits WHERE key = 'sync:day'",
      )
    ).map(({ window_start, count }) => [window_start, count])
  /** Starts an upload of `parts` chunks and returns the answer to the first one. */
  const start = async (parts: number) =>
    sync.sendChunk(
      await prepare('a'.repeat(parts), { checksum: await sha256Hex(crypto.getRandomValues(new Uint8Array(8))) }, parts),
      0,
      { cookie: owner },
    )

  it('are all counted when an upload starts, for all pages together', async () => {
    await start(3)
    expect(await day()).toEqual([[today, 3]])
    await env.DB.prepare("UPDATE sync_snapshots SET slug = 'trang-khac'").run()
    await start(2)
    expect(await day()).toEqual([[today, 5]])
  })

  it('do not include a chunk sent again, the data of the latest snapshot, or a refused upload', async () => {
    const upload = await prepare('abcdef', {}, 3)
    for (const idx of [0, 0, 1, 1, 2, 2]) await sendChunk(upload, idx)
    expect((await push('abcdef')).status).toBe(200)
    await seed(400, { slug: 'trang-khac', size: TOTAL_BUDGET_BYTES - 10 })
    expect((await push('quá lớn')).status).toBe(507)
    expect((await sendChunk(await prepare('x'), 0, { chunkSize: 2 })).status).toBe(400)
    expect(await day()).toEqual([[today, 3]])
  })

  it('count once when the first chunk of an upload arrives twice at the same time', async () => {
    const upload = await prepare('abcdef', {}, 3)
    await seed(1, { size: PAGE_BUDGET_BYTES - 5 })
    await seed(2)
    const raced = beforeStoring(async () => {
      expect((await sendChunk(upload, 0)).status).toBe(202)
    })
    expect((await sync.sendChunk(upload, 0, { cookie: owner, env: { DB: raced } })).status).toBe(202)
    expect(await day()).toEqual([[today, 3]])
  })

  it('end with 429 and the time until midnight UTC; nothing is stored or deleted for it', async () => {
    await seed(1, { size: PAGE_BUDGET_BYTES })
    await seed(2)
    await setDay(MAX_CHUNKS_PER_DAY)
    const response = await start(1)
    expect(response.status).toBe(429)
    expect(Number(response.headers.get('Retry-After'))).toBe((today + DAY_MS - NOW) / 1000)
    expect(await response.json()).toEqual({ v: 1, error: 'daily_limit' })
    expect(await snapshotIds()).toEqual([1, 2])
    expect(await day()).toEqual([[today, MAX_CHUNKS_PER_DAY]])
  })

  it('include the mark for the same data once more, which is refused after them', async () => {
    const marks = () => rows('SELECT created_at AS createdAt, edited FROM sync_snapshots')
    await push('abc', { createdAt: NOW - 5000 })
    await push('abc', { createdAt: NOW - 4000, edited: true })
    expect(await day()).toEqual([[today, 2]])
    await setDay(MAX_CHUNKS_PER_DAY)
    expect(await push('abc', { createdAt: NOW - 3000, edited: true })).toEqual({
      status: 429,
      body: { v: 1, error: 'daily_limit' },
    })
    expect(await marks()).toEqual([{ createdAt: NOW - 4000, edited: 1 }])
    expect((await push('abc', { createdAt: NOW - 2000 })).status).toBe(200)
    expect(await day()).toEqual([[today, MAX_CHUNKS_PER_DAY]])
  })

  it('let an upload finish that began before they ran out', async () => {
    await setDay(MAX_CHUNKS_PER_DAY - 3)
    const upload = await prepare('abcdef', {}, 3)
    await sendChunk(upload, 0)
    expect((await start(1)).status).toBe(429)
    expect((await sendChunk(upload, 1)).status).toBe(202)
    expect((await sendChunk(upload, 2)).status).toBe(201)
  })

  it('keep a reserve for small uploads', async () => {
    await setDay(MAX_CHUNKS_PER_DAY - RESERVED_CHUNKS - SMALL_UPLOAD_CHUNKS)
    expect((await start(SMALL_UPLOAD_CHUNKS + 1)).status).toBe(429)
    expect((await start(SMALL_UPLOAD_CHUNKS)).status).toBe(202)
    expect((await start(SMALL_UPLOAD_CHUNKS + 1)).status).toBe(429)
    expect((await start(SMALL_UPLOAD_CHUNKS)).status).toBe(202)
    await setDay(MAX_CHUNKS_PER_DAY - 1)
    expect((await start(2)).status).toBe(429)
    expect((await start(1)).status).toBe(201)
  })

  it('cannot be exceeded by uploads that start together', async () => {
    await setDay(MAX_CHUNKS_PER_DAY - 5)
    const answers = await Promise.all(Array.from({ length: 4 }, () => start(2)))
    expect(answers.filter(({ status }) => status === 202)).toHaveLength(2)
    expect(await day()).toEqual([[today, MAX_CHUNKS_PER_DAY - 1]])
    expect(await snapshotIds()).toHaveLength(2)

    const raced = beforeStoring(() => setDay(MAX_CHUNKS_PER_DAY))
    const late = await sync.sendChunk(await prepare('mới'), 0, { cookie: owner, env: { DB: raced } })
    expect(late.status).toBe(503)
    expect(await snapshotIds()).toHaveLength(2)
  })

  it('start again at midnight UTC, and a clock that is still before it changes nothing', async () => {
    owner = await cookieFor('owner', { expiresAt: today + DAY_MS + 600_000 })
    await setDay(MAX_CHUNKS_PER_DAY)
    at(today + DAY_MS - 1 - NOW)
    expect((await start(1)).headers.get('Retry-After')).toBe('1')
    at(today + DAY_MS - NOW)
    expect((await start(2)).status).toBe(202)
    expect(await day()).toEqual([[today + DAY_MS, 2]])
    at(today + DAY_MS - 1 - NOW)
    expect((await start(3)).status).toBe(202)
    expect(await day()).toEqual([[today + DAY_MS, 5]])
  })

  it('count nothing for a start that loses the last space to another upload', async () => {
    const raced = beforeStoring(() => seed(1, { slug: 'trang-khac', size: TOTAL_BUDGET_BYTES }))
    const response = await sync.sendChunk(await prepare('mới'), 0, { cookie: owner, env: { DB: raced } })
    expect(response.status).toBe(503)
    expect(await day()).toEqual([])
  })

  it('leave the reserve to small uploads, also when another upload reaches it first', async () => {
    const raced = beforeStoring(() => setDay(MAX_CHUNKS_PER_DAY - RESERVED_CHUNKS - 1))
    const large = await prepare('abcde', {}, SMALL_UPLOAD_CHUNKS + 1)
    expect((await sync.sendChunk(large, 0, { cookie: owner, env: { DB: raced } })).status).toBe(503)
    expect(await snapshotIds()).toEqual([])
  })

  it.each([1, 10])(
    'leave 15,000 of D1’s daily writes to the rest, even in a flood of refusals and passwords: uploads of %i chunks',
    async (parts) => {
      let counting = countingWrites()
      // The last one pushes out a snapshot of the same number of chunks.
      for (let round = 0; round <= SYNC_KEEP_SNAPSHOTS; round++) {
        at(round)
        counting = countingWrites()
        const visitor = { cookie: owner, env: { DB: counting.db } }
        const upload = await prepare(String(round).padStart(2, '0').repeat(parts), {}, parts)
        for (let idx = 0; idx < parts; idx++) await sync.sendChunk(upload, idx, visitor)
      }
      expect(await snapshotIds()).toHaveLength(SYNC_KEEP_SNAPSHOTS)
      expect(counting.written()).toBe(8 + 3 * parts)
      // The local database counts a deleted row once. To be safe, its index entries too: 2 of a snapshot, 1 of a chunk.
      const perUpload = counting.written() + 2 + parts
      const refusals = MAX_DENIED_PER_MINUTE * 24 * 60 * 6
      // Three pages with a password; 5 for each attempt of a new network (login.ts).
      const passwords = 3 * PAGE_LIMIT.max * (DAY_MS / PAGE_LIMIT.windowMs) * 5
      expect((perUpload / parts) * MAX_CHUNKS_PER_DAY + refusals + passwords).toBeLessThanOrEqual(85_000)
    },
    30_000,
  )
})

it('needs far fewer than the 50 D1 queries of one request, even when everything happens at once', async () => {
  let queries = 0
  const counting = new Proxy(env.DB, {
    get(db, property) {
      if (property === 'prepare') queries++
      const value = Reflect.get(db, property, db)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })
  await seed(1, { size: PAGE_BUDGET_BYTES - 1 })
  await seed(2, { createdAt: NOW - 1 })
  const response = await sync.sendChunk(await prepare('mới'), 0, { cookie: owner, env: { DB: counting } })
  expect(response.status).toBe(201)
  expect(await snapshotIds()).not.toContain(1)
  expect(queries).toBeLessThanOrEqual(20)
})
