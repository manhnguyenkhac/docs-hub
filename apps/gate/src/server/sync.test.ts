// The data sync endpoints: who may call them, and the contract with the page script's own transport (T5.2).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '../client/payload.ts'
import { fetchSyncState, uploadSnapshot } from '../client/transport.ts'
import { SYNC_KEEP_SNAPSHOTS, type SyncStateResponse } from '../sync-protocol.ts'
import { addShareLink, clearDatabase, cookieFor, env, HOST, SLUG, send, setRule, type Visitor } from './test/harness.ts'
import {
  addPage,
  DEVICE,
  FROM_PAGE,
  prepare,
  SNAPSHOT,
  STATE,
  seed,
  sendChunk,
  setBackup,
  setExclude,
  snapshotIds,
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

const download = (id: number, idx = 0) => send(`${SNAPSHOT}?id=${id}&idx=${idx}`, { cookie: owner, headers: FROM_PAGE })

describe('who may sync', () => {
  /** One request to each endpoint: state, download and upload. */
  const callAll = async (visitor: Visitor) => {
    const headers = { ...FROM_PAGE, ...visitor.headers }
    return [
      await send(STATE, { ...visitor, headers }),
      await send(`${SNAPSHOT}?id=1&idx=0`, { ...visitor, headers }),
      await sendChunk(await prepare('{"a":1}'), 0, visitor),
    ]
  }
  const statuses = async (visitor: Visitor) => (await callAll(visitor)).map(({ status }) => status)

  beforeEach(() => seed(1))

  it.each(['private', 'password', 'link', 'public'])('is the owner only, on a %s page', async (visibility) => {
    await setRule(visibility)
    await addShareLink({ id: 1, tokenHash: 'a'.repeat(64) })
    for (const kind of ['password', 'link'] as const) {
      const cookie = await cookieFor(kind, { expiresAt: NOW + 60_000 })
      expect(await statuses({ cookie }), kind).toEqual([401, 401, 401])
    }
    expect(await statuses({})).toEqual([401, 401, 401])
    expect(await snapshotIds()).toEqual([1])
    expect(await statuses({ cookie: owner })).toEqual([200, 200, 201])
  })

  it('is nobody on a page that was taken down', async () => {
    await setRule('gone')
    expect(await statuses({ cookie: owner })).toEqual([410, 410, 410])
  })

  it.each([
    ['without the marker header', { 'X-Docs-Hub-Sync': '' }],
    ['with another marker', { 'X-Docs-Hub-Sync': 'true' }],
    ['from a sibling page', { 'Sec-Fetch-Site': 'same-site' }],
    ['from another site', { 'Sec-Fetch-Site': 'cross-site' }],
    ['typed into the address bar', { 'Sec-Fetch-Site': 'none' }],
  ])('refuses a request %s', async (_name, headers) => {
    expect(await statuses({ cookie: owner, headers })).toEqual([403, 403, 403])
    expect(await snapshotIds()).toEqual([1])
  })

  it('accepts a browser without Sec-Fetch-Site', async () => {
    const response = await send(STATE, { cookie: owner, headers: { 'X-Docs-Hub-Sync': '1' } })
    expect(response.status).toBe(200)
  })

  it('answers 404 when sync is off for the page or the hub does not know it', async () => {
    await addPage(SLUG, 0)
    expect(await statuses({ cookie: owner })).toEqual([404, 404, 404])
    await env.DB.prepare('DELETE FROM pages').run()
    expect(await statuses({ cookie: owner })).toEqual([404, 404, 404])
    // The hub keeps the list of a page that was removed.
    await setExclude(SLUG, { localStorage: ['pin'] })
    expect(await statuses({ cookie: owner })).toEqual([404, 404, 404])
    expect(await snapshotIds()).toEqual([1])
  })

  it('knows no other method', async () => {
    for (const [path, method, allow] of [
      [STATE, 'POST', 'GET'],
      [STATE, 'OPTIONS', 'GET'],
      [SNAPSHOT, 'PUT', 'GET, POST'],
      [SNAPSHOT, 'DELETE', 'GET, POST'],
      [SNAPSHOT, 'OPTIONS', 'GET, POST'],
    ] as const) {
      const response = await send(path, { method, cookie: owner, headers: FROM_PAGE })
      expect(response.status, `${method} ${path}`).toBe(405)
      expect(response.headers.get('Allow')).toBe(allow)
    }
  })

  it('never sends a CORS header and never lets an answer be cached', async () => {
    const sibling = { Origin: 'https://trang-khac.pages.test', 'Access-Control-Request-Method': 'POST' }
    const responses = [
      ...(await callAll({ cookie: owner, headers: { Origin: HOST } })),
      ...(await callAll({ cookie: owner, headers: sibling })),
      ...(await callAll({})),
      await send(SNAPSHOT, { method: 'OPTIONS', headers: sibling }),
      await send(SNAPSHOT, { method: 'OPTIONS', cookie: owner, headers: { ...FROM_PAGE, ...sibling } }),
    ]
    for (const { status, headers } of responses) {
      expect([...headers.keys()].filter((name) => name.startsWith('access-control-'))).toEqual([])
      expect(headers.get('Cache-Control'), String(status)).toBe('private, no-store')
      expect(headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
      expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
    }
  })
})

describe('with the page script’s own transport', () => {
  const fetchFn = (path: string, init?: RequestInit) => {
    const { method = 'GET', body } = init ?? {}
    const headers = { ...FROM_PAGE, ...(init?.headers as Record<string, string>) }
    return send(path, { method, cookie: owner, headers, ...(body ? { body } : {}) })
  }
  /** Uploads `text` like sync.js: the same cuts, the same requests. */
  const upload = async (text: string, createdAt = NOW) => {
    const { chunks, meta } = await prepare(text)
    const chunkChecksums = await Promise.all(chunks.map(sha256Hex))
    const snapshot = { gen: 1, createdAt, size: meta.size, checksum: meta.checksum, chunks, chunkChecksums }
    const ids = { deviceId: DEVICE, baseVersion: null, reset: 0 }
    const result = await uploadSnapshot(fetchFn, snapshot, ids, { reason: 'interval', keepalive: false })
    if (!result.ok) throw new Error(`the upload was refused with ${result.status}`)
    return { snapshot, result }
  }

  // 5 MB through workerd and D1: slow on a busy machine.
  it('a 5 MB snapshot comes back byte for byte', async () => {
    const line = 'Dữ liệu đồng bộ của trang — ệ𝄞;'
    const filler = line.repeat(Math.ceil(5_000_000 / new TextEncoder().encode(line).byteLength))
    // The second chunk starts with U+FEFF, which decoders drop unless told not to.
    const start = new TextDecoder().decode((await prepare(filler)).chunks[0])
    const { snapshot, result } = await upload(`${start}﻿${filler.slice(start.length)}`)
    const { size, checksum, chunks } = snapshot
    expect(size).toBeGreaterThan(5_000_000)
    expect(result).toMatchObject({ duplicate: false, previous: null })

    const { state } = await fetchSyncState(fetchFn)
    const about = { createdAt: NOW, deviceId: DEVICE, baseVersion: null }
    expect(state?.latest).toEqual({ id: result.id, size, checksum, chunks: chunks.length, ...about })

    const parts: Uint8Array[] = []
    for (let idx = 0; idx < chunks.length; idx++) {
      const response = await download(result.id, idx)
      expect(response.headers.get('Content-Type')).toBe('text/plain;charset=UTF-8')
      parts.push(new Uint8Array(await response.arrayBuffer()))
    }
    expect([...(parts[1]?.slice(0, 3) ?? [])]).toEqual([0xef, 0xbb, 0xbf])
    const whole = new Uint8Array(await new Blob(parts as Uint8Array<ArrayBuffer>[]).arrayBuffer())
    expect(await sha256Hex(whole)).toBe(checksum)
  }, 30_000)

  it('the state and the answers to uploads are what it expects', async () => {
    const hubPage = `https://hub.test/pages/${SLUG}`
    // Both clocks stand at NOW here, so any other `now` from the gate would give a skew.
    const empty = { enabled: true, skew: 0, hubPage, reset: 0, latest: null, history: [] }
    expect(await fetchSyncState(fetchFn)).toEqual({ status: 200, state: empty })

    const first = await upload('{"a":1}', NOW - 5000)
    const second = await upload('{"a":2}', NOW - 4000)
    expect(second.result).toMatchObject({ duplicate: false, previous: { id: first.result.id } })
    const again = await upload('{"a":2}', NOW - 3000)
    expect(again.result).toEqual({ ok: true, duplicate: true, id: second.result.id, previous: null })

    const { state } = await fetchSyncState(fetchFn)
    expect(state?.history.map(({ id }) => id)).toEqual([second.result.id, first.result.id])
    expect(state?.latest).toEqual(state?.history[0])
  })

  it('a page that goes by another list of what is never uploaded gets no state and stores nothing', async () => {
    await upload('{"a":1}')
    const exclude = await setExclude(SLUG, { localStorage: ['pin'] })
    expect(await fetchSyncState(fetchFn)).toEqual({ status: 412, state: null })
    expect(await fetchSyncState(fetchFn, 'f'.repeat(16))).toEqual({ status: 412, state: null })
    expect((await fetchSyncState(fetchFn, exclude)).state?.enabled).toBe(true)

    const { chunks, meta } = await prepare('{"a":2}')
    const chunkChecksums = await Promise.all(chunks.map(sha256Hex))
    const snapshot = { gen: 1, createdAt: NOW, size: meta.size, checksum: meta.checksum, chunks, chunkChecksums }
    const ids = { deviceId: DEVICE, baseVersion: null, reset: 0 }
    const opts = { reason: 'interval', keepalive: false } as const
    expect(await uploadSnapshot(fetchFn, snapshot, ids, opts)).toEqual({ ok: false, status: 412, disable: true })
    expect(await uploadSnapshot(fetchFn, snapshot, ids, { ...opts, exclude })).toMatchObject({ ok: true })
  })

  it('the state never lists more than the protocol allows', async () => {
    for (let id = 1; id <= SYNC_KEEP_SNAPSHOTS + 2; id++) await seed(id)
    const response = await send(STATE, { cookie: owner, headers: FROM_PAGE })
    const { latest, history } = await response.json<SyncStateResponse>()
    expect(history).toHaveLength(SYNC_KEEP_SNAPSHOTS + 1)
    expect(latest?.id).toBe(SYNC_KEEP_SNAPSHOTS + 2)
  })
})

it('the state reads no rows of other pages', async () => {
  let read = 0
  const counting = new Proxy(env.DB, {
    get(db, property) {
      const value = Reflect.get(db, property, db)
      if (property !== 'batch') return typeof value === 'function' ? value.bind(db) : value
      return async (statements: D1PreparedStatement[]) => {
        const results = await db.batch(statements)
        for (const { meta } of results) read += meta.rows_read
        return results
      }
    },
  })
  const rowsRead = async () => {
    read = 0
    expect((await send(STATE, { cookie: owner, headers: FROM_PAGE, env: { DB: counting } })).status).toBe(200)
    return read
  }
  await seed(1)
  await setExclude(SLUG, {})
  const alone = await rowsRead()
  expect(alone).toBeGreaterThan(0)
  for (let id = 2; id <= 20; id++) await seed(id, { slug: 'trang-khac' })
  expect(await rowsRead()).toBe(alone)
})

describe('the history while a snapshot is being backed up', () => {
  const history = async () => {
    const response = await send(STATE, { cookie: owner, headers: FROM_PAGE })
    const state = await response.json<SyncStateResponse>()
    expect(state.latest).toEqual(state.history[0])
    return state.history.map(({ id }) => id).sort((a, b) => a - b)
  }
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

  it('has 31 entries when 32 are stored, also after the backup has ended', async () => {
    // Stored: the one being backed up, the latest, and 30 newer uploads that lost to it.
    await seed(2, { createdAt: NOW })
    for (const id of [1, ...range(3, SYNC_KEEP_SNAPSHOTS + 1)]) await seed(id)
    await seed(SYNC_KEEP_SNAPSHOTS + 2, { createdAt: 1 })
    await setBackup(1)
    expect(await snapshotIds()).toHaveLength(SYNC_KEEP_SNAPSHOTS + 2)
    expect(await history()).toEqual(range(2, SYNC_KEEP_SNAPSHOTS + 2))
    await setBackup(null)
    expect(await history()).toEqual(range(2, SYNC_KEEP_SNAPSHOTS + 2))
  })

  it('lists an upload that 30 others overtook, and not the one being backed up, when only one of them fits', async () => {
    await seed(1, { createdAt: NOW })
    // 2 has just been stored, 3 is being backed up.
    for (const id of range(2, SYNC_KEEP_SNAPSHOTS + 2)) await seed(id)
    await setBackup(3)
    expect(await history()).toEqual([1, 2, ...range(4, SYNC_KEEP_SNAPSHOTS + 2)])
  })

  it('leaves it out before a change the owner made, however new the one being backed up is', async () => {
    // 27 changes by the owner, the latest and two newer uploads without a change by the owner, which keep their place;
    // 40 is what the app wrote by itself before those, and only kept for the backup.
    for (const id of range(1, SYNC_KEEP_SNAPSHOTS - 3)) await seed(id, { edited: true })
    for (const id of [40, 41, 42]) await seed(id)
    await seed(43, { createdAt: NOW })
    await setBackup(40)
    expect(await history()).toEqual([...range(1, SYNC_KEEP_SNAPSHOTS - 3), 41, 42, 43])
  })

  it('lists the newest few without a change by the owner, like the pruning', async () => {
    for (const id of range(1, SYNC_KEEP_SNAPSHOTS + 1)) await seed(id, { edited: true })
    for (const id of [40, 41]) await seed(id)
    await seed(42, { createdAt: NOW, edited: true })
    expect(await history()).toEqual([...range(4, SYNC_KEEP_SNAPSHOTS + 1), 40, 41, 42])
  })

  it('leaves that snapshot out only when nothing else keeps it', async () => {
    for (const id of range(1, SYNC_KEEP_SNAPSHOTS + 1)) await seed(id)
    await setBackup(1)
    expect(await history()).toEqual(range(2, SYNC_KEEP_SNAPSHOTS + 1))
    for (const id of [2, SYNC_KEEP_SNAPSHOTS + 1]) {
      await setBackup(id)
      expect(await history()).toContain(id)
    }
    // An old upload that is the latest stays listed, backed up or not.
    await seed(400, { createdAt: 1 })
    await env.DB.prepare('UPDATE sync_snapshots SET created_at = ? WHERE id = 2').bind(NOW).run()
    await setBackup(2)
    expect(await history()).toContain(2)
  })
})

describe('a download', () => {
  it('gives a chunk of a complete snapshot of this page, anything else is 404', async () => {
    await seed(1)
    await seed(2, { unfinished: true })
    await seed(3, { slug: 'trang-khac' })
    await addPage('trang-khac')
    const ok = await download(1)
    expect([ok.status, await ok.text()]).toEqual([200, 'x'])
    for (const [id, idx] of [
      [1, 1],
      [2, 0],
      [3, 0],
      [4, 0],
    ] as const) {
      expect((await download(id, idx)).status, `${id}/${idx}`).toBe(404)
    }
  })

  it('ends with 404 when the snapshot is pruned between two chunks', async () => {
    const upload = await prepare('abcdef', { createdAt: NOW - 1000 }, 2)
    await sendChunk(upload, 0, { cookie: owner })
    const { id } = await (await sendChunk(upload, 1, { cookie: owner })).json<{ id: number }>()
    expect(await (await download(id, 0)).text()).toBe('abc')
    for (let index = 1; index <= SYNC_KEEP_SNAPSHOTS; index++) {
      const newer = await prepare(`bản ${index}`, { createdAt: NOW - 500 + index })
      expect((await sendChunk(newer, 0, { cookie: owner })).status).toBe(201)
    }
    expect((await download(id, 1)).status).toBe(404)
  })

  it.each(['', '?id=1', '?idx=0', '?id=0&idx=0', '?id=1&idx=-1', '?id=1&idx=01', '?id=1e3&idx=0', '?id=1%20&idx=0'])(
    'answers 400 for the query "%s"',
    async (query) => {
      const response = await send(`${SNAPSHOT}${query}`, { cookie: owner, headers: FROM_PAGE })
      expect(response.status).toBe(400)
    },
  )
})
