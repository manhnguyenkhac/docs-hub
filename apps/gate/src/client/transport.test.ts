import { describe, expect, it, vi } from 'vitest'
import { SYNC_MARKER_HEADER, SYNC_META_HEADER, SYNC_SNAPSHOT_PATH, type SyncUploadMeta } from '../sync-protocol'
import { type PreparedSnapshot, sha256Hex } from './payload'
import { fetchSyncState, isRetryableStatus, parseSyncState, uploadSnapshot } from './transport'

const DEVICE_A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const latest = { id: 12, createdAt: 1_765_000_000_000, checksum: 'ab'.repeat(32), size: 10, deviceId: DEVICE_A }

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function snapshot(parts: string[]): Promise<PreparedSnapshot> {
  const chunks = parts.map((p) => new TextEncoder().encode(p))
  const whole = new TextEncoder().encode(parts.join(''))
  return {
    gen: 1,
    createdAt: 1_765_000_000_123,
    size: whole.byteLength,
    checksum: await sha256Hex(whole),
    chunks,
    chunkChecksums: await Promise.all(chunks.map((c) => sha256Hex(c))),
  }
}

type FetchCall = [string, RequestInit]

function headersOf(call: FetchCall | undefined): Record<string, string> {
  return (call?.[1].headers ?? {}) as Record<string, string>
}

function metaOf(call: FetchCall | undefined): SyncUploadMeta {
  return JSON.parse(headersOf(call)[SYNC_META_HEADER] ?? 'null') as SyncUploadMeta
}

const ids = { deviceId: DEVICE_A, baseVersion: 3 }

describe('parseSyncState', () => {
  it('accepts {v:1, enabled:true, latest:null} and a full latest', () => {
    expect(parseSyncState({ v: 1, enabled: true, latest: null })).toEqual({ enabled: true, latest: null })
    expect(parseSyncState({ v: 1, enabled: true, latest: { ...latest, extra: 1 } })).toEqual({ enabled: true, latest })
  })

  it('rejects wrong v, a non-boolean enabled, a bad latest and non-objects', () => {
    expect(parseSyncState({ v: 2, enabled: true, latest: null })).toBeNull()
    expect(parseSyncState({ v: 1, enabled: 'yes', latest: null })).toBeNull()
    expect(parseSyncState({ v: 1, enabled: true, latest: { ...latest, id: undefined } })).toBeNull()
    expect(parseSyncState({ v: 1, enabled: true, latest: { ...latest, id: 's1' } })).toBeNull()
    expect(parseSyncState({ v: 1, enabled: true, latest: { ...latest, size: '10' } })).toBeNull()
    for (const deviceId of ['', 'dev-a', `${DEVICE_A} `, DEVICE_A.toUpperCase(), 'x'.repeat(10_000)]) {
      expect(parseSyncState({ v: 1, enabled: true, latest: { ...latest, deviceId } })).toBeNull()
    }
    expect(parseSyncState({ v: 1, enabled: true })).toBeNull()
    expect(parseSyncState('<!doctype html>')).toBeNull()
    expect(parseSyncState(null)).toBeNull()
    expect(parseSyncState([])).toBeNull()
  })
})

describe('fetchSyncState', () => {
  it('sends the marker, cache no-store and a ?t= query', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { v: 1, enabled: true, latest }))
    expect(await fetchSyncState(fetchFn)).toEqual({ status: 200, state: { enabled: true, latest } })
    const [url, init] = fetchFn.mock.calls[0] as FetchCall
    expect(url).toMatch(/^\/__hub\/sync\/state\?t=\d+$/)
    expect(init.cache).toBe('no-store')
    expect(init.credentials).toBe('same-origin')
    expect((init.headers as Record<string, string>)[SYNC_MARKER_HEADER]).toBe('1')
  })

  it('maps 403, 404, 500, a network error and bad JSON to state null', async () => {
    for (const status of [403, 404, 410, 500]) {
      expect(await fetchSyncState(async () => json(status, { v: 1, enabled: false }))).toEqual({ status, state: null })
    }
    expect(
      await fetchSyncState(async () => {
        throw new TypeError('offline')
      }),
    ).toEqual({ status: 0, state: null })
    expect(await fetchSyncState(async () => new Response('<html>', { status: 200 }))).toEqual({
      status: 200,
      state: null,
    })
  })

  it('retries only network errors and 5xx', () => {
    expect([0, 500, 502, 503].every(isRetryableStatus)).toBe(true)
    expect([200, 400, 401, 403, 404, 405, 410, 429].some(isRetryableStatus)).toBe(false)
  })
})

describe('uploadSnapshot', () => {
  it('a one-chunk upload POSTs once with the marker, the full meta and the exact body bytes', async () => {
    const snap = await snapshot(['{"v":1,"đ":"ữ"}'])
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json(201, { v: 1, id: 13 }))
    const result = await uploadSnapshot(fetchFn, snap, ids, { reason: 'start', keepalive: false, uploadId: 'u-1' })
    expect(result).toEqual({ ok: true, id: 13, duplicate: false })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const call = fetchFn.mock.calls[0] as FetchCall
    expect(call[0]).toBe(SYNC_SNAPSHOT_PATH)
    expect(call[1].method).toBe('POST')
    expect(call[1].keepalive).toBe(false)
    expect(headersOf(call)[SYNC_MARKER_HEADER]).toBe('1')
    expect(headersOf(call)['Content-Type']).toBe('text/plain;charset=UTF-8')
    expect(metaOf(call)).toEqual({
      v: 1,
      upload: 'u-1',
      idx: 0,
      count: 1,
      size: snap.size,
      checksum: snap.checksum,
      chunkSize: snap.size,
      chunkChecksum: snap.checksum,
      deviceId: DEVICE_A,
      baseVersion: 3,
      createdAt: snap.createdAt,
      reason: 'start',
    })
    expect(call[1].body).toBe(snap.chunks[0])
  })

  it('keepalive is true only when requested and the snapshot is one chunk of at most 60,000 bytes', async () => {
    const cases: [PreparedSnapshot, boolean, boolean][] = [
      [await snapshot(['a'.repeat(60_000)]), true, true],
      [await snapshot(['a'.repeat(60_001)]), true, false],
      [await snapshot(['a', 'b']), true, false],
      [await snapshot(['a']), false, false],
    ]
    for (const [snap, requested, expected] of cases) {
      const fetchFn = vi.fn(async (_url: string, init?: RequestInit) =>
        init && metaOf([_url, init]).idx === snap.chunks.length - 1 ? json(201, { v: 1, id: 1 }) : json(202, {}),
      )
      await uploadSnapshot(fetchFn, snap, ids, { reason: 'hidden', keepalive: requested })
      for (const call of fetchFn.mock.calls) expect((call as FetchCall)[1].keepalive).toBe(expected)
    }
  })

  it('a 3-chunk upload POSTs in order with one upload id and returns the id from the 201', async () => {
    const snap = await snapshot(['aaa', 'bbb', 'cc'])
    const seen: SyncUploadMeta[] = []
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const meta = metaOf([url, init ?? {}])
      seen.push(meta)
      return meta.idx < 2 ? json(202, { v: 1, received: meta.idx }) : json(201, { v: 1, id: 99 })
    })
    expect(await uploadSnapshot(fetchFn, snap, ids, { reason: 'interval', keepalive: false })).toEqual({
      ok: true,
      id: 99,
      duplicate: false,
    })
    expect(seen.map((m) => m.idx)).toEqual([0, 1, 2])
    expect(new Set(seen.map((m) => m.upload)).size).toBe(1)
    expect(seen.map((m) => m.count)).toEqual([3, 3, 3])
    expect(seen.map((m) => m.chunkChecksum)).toEqual(snap.chunkChecksums)
    expect(seen.map((m) => m.chunkSize)).toEqual([3, 3, 2])
  })

  it('stops at the first unexpected chunk answer', async () => {
    const snap = await snapshot(['aaa', 'bbb', 'cc'])
    const fetchFn = vi.fn(async () => json(409, { v: 1 }))
    expect(await uploadSnapshot(fetchFn, snap, ids, { reason: 'interval', keepalive: false })).toEqual({
      ok: false,
      status: 409,
      disable: false,
    })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('retries once without keepalive after a TypeError', async () => {
    const snap = await snapshot(['small'])
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.keepalive) throw new TypeError('keepalive quota')
      return json(201, { v: 1, id: 5 })
    })
    expect(await uploadSnapshot(fetchFn, snap, ids, { reason: 'pagehide', keepalive: true })).toEqual({
      ok: true,
      id: 5,
      duplicate: false,
    })
    expect(fetchFn.mock.calls.map((c) => (c as FetchCall)[1].keepalive)).toEqual([true, false])
  })

  it('401, 403, 404, 405 and 410 return disable: true; 500 and network errors do not', async () => {
    const snap = await snapshot(['x'])
    for (const status of [401, 403, 404, 405, 410]) {
      expect(
        await uploadSnapshot(async () => json(status, {}), snap, ids, { reason: 'start', keepalive: false }),
      ).toEqual({ ok: false, status, disable: true })
    }
    expect(await uploadSnapshot(async () => json(500, {}), snap, ids, { reason: 'start', keepalive: false })).toEqual({
      ok: false,
      status: 500,
      disable: false,
    })
    const offline = async () => {
      throw new TypeError('offline')
    }
    expect(await uploadSnapshot(offline, snap, ids, { reason: 'start', keepalive: false })).toEqual({
      ok: false,
      status: 0,
      disable: false,
    })
  })

  it('a 200 duplicate returns ok with duplicate: true; a bad id is a failure', async () => {
    const snap = await snapshot(['x'])
    const dup = async () => json(200, { v: 1, id: 4, duplicate: true })
    expect(await uploadSnapshot(dup, snap, ids, { reason: 'start', keepalive: false })).toEqual({
      ok: true,
      id: 4,
      duplicate: true,
    })
    const bad = async () => json(201, { v: 1, id: 's4' })
    expect(await uploadSnapshot(bad, snap, ids, { reason: 'start', keepalive: false })).toEqual({
      ok: false,
      status: 201,
      disable: false,
    })
  })

  it('the first fetch is issued synchronously', async () => {
    const snap = await snapshot(['x'])
    const fetchFn = vi.fn(async () => json(201, { v: 1, id: 1 }))
    const pending = uploadSnapshot(fetchFn, snap, ids, { reason: 'pagehide', keepalive: true })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    await pending
  })
})
