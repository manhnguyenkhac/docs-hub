import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SYNC_KEEP_SNAPSHOTS,
  SYNC_MARKER_HEADER,
  SYNC_MAX_CHUNKS,
  SYNC_META_HEADER,
  SYNC_SNAPSHOT_PATH,
  type SyncUploadMeta,
} from '../sync-protocol'
import { type PreparedSnapshot, sha256Hex } from './payload'
import {
  clockSkew,
  downloadSnapshot,
  fetchSyncState,
  hubPageUrl,
  isRetryableStatus,
  parseSyncState,
  uploadSnapshot,
} from './transport'

const DEVICE_A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const latest = {
  id: 12,
  createdAt: 1_765_000_000_000,
  checksum: 'ab'.repeat(32),
  size: 10,
  chunks: 1,
  deviceId: DEVICE_A,
  baseVersion: null,
}
const older = { ...latest, id: 11, createdAt: latest.createdAt - 1, baseVersion: 7 }
const body = {
  v: 1,
  enabled: true,
  now: 1_765_000_000_500,
  slug: 'ghi-chu',
  hubUrl: 'https://hub.example',
  reset: 4,
  latest,
  history: [latest, older],
}
const parsed = {
  enabled: true,
  skew: 0,
  hubPage: 'https://hub.example/pages/ghi-chu',
  reset: 4,
  latest,
  history: [latest, older],
}

/** The gate answered at once, and both clocks agree. */
const parse = (json: unknown) => parseSyncState(json, body.now, body.now)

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

const ids = { deviceId: DEVICE_A, baseVersion: 3, reset: 2 }

describe('parseSyncState', () => {
  it('accepts a page without snapshots, a full answer, and enabled: false without anything else', () => {
    expect(parse({ ...body, latest: null, history: [] })).toEqual({ ...parsed, latest: null, history: [] })
    expect(parse({ ...body, latest: { ...latest, extra: 1 } })).toEqual(parsed)
    expect(parse({ v: 1, enabled: false })).toMatchObject({ enabled: false, latest: null })
  })

  it('rejects wrong v, a non-boolean enabled, a bad latest and non-objects', () => {
    expect(parse({ ...body, v: 2 })).toBeNull()
    expect(parse({ ...body, enabled: 'yes' })).toBeNull()
    for (const bad of [
      { id: undefined },
      { id: 's1' },
      { createdAt: '1' },
      { checksum: '' },
      { size: '10' },
      { size: 20_000_001 },
      { chunks: undefined },
      { chunks: 0 },
      { chunks: SYNC_MAX_CHUNKS + 1 },
      { baseVersion: undefined },
      { baseVersion: 0 },
      ...['', 'dev-a', `${DEVICE_A} `, DEVICE_A.toUpperCase(), 'x'.repeat(10_000)].map((deviceId) => ({ deviceId })),
    ]) {
      expect(parse({ ...body, latest: { ...latest, ...bad } }), JSON.stringify(bad)).toBeNull()
      expect(parse({ ...body, history: [latest, { ...older, ...bad }] }), JSON.stringify(bad)).toBeNull()
    }
    for (const reset of [-1, 1.5, '3', null]) expect(parse({ ...body, reset }), String(reset)).toBeNull()
    for (const missing of ['now', 'latest', 'history', 'reset'] as const) {
      expect(parse({ ...body, [missing]: undefined }), missing).toBeNull()
    }
    // The latest one is kept in addition when newer uploads pushed it out of the count.
    expect(parse({ ...body, history: Array(SYNC_KEEP_SNAPSHOTS + 1).fill(latest) })).not.toBeNull()
    expect(parse({ ...body, history: Array(SYNC_KEEP_SNAPSHOTS + 2).fill(latest) })).toBeNull()
    expect(parse('<!doctype html>')).toBeNull()
    expect(parse(null)).toBeNull()
    expect(parse([])).toBeNull()
  })

  it('links only to an https origin or http://localhost, and works without a hub address', () => {
    expect(hubPageUrl('https://hub.example', 'ghi-chu')).toBe('https://hub.example/pages/ghi-chu')
    expect(hubPageUrl('http://localhost:5173', 'ghi-chu')).toBe('http://localhost:5173/pages/ghi-chu')
    for (const bad of [
      undefined,
      '',
      'hub.example',
      'http://hub.example',
      'https://hub.example/',
      'https://hub.example/x?y',
      'https://user@hub.example',
      'javascript:alert(1)',
      'data:text/html,x',
    ]) {
      expect(hubPageUrl(bad, 'ghi-chu'), String(bad)).toBeNull()
    }
    expect(hubPageUrl('https://hub.example', undefined)).toBeNull()
    expect(hubPageUrl('https://hub.example', '../login')).toBe('https://hub.example/pages/..%2Flogin')
    expect(parse({ ...body, hubUrl: 'javascript:alert(1)' })).toEqual({ ...parsed, hubPage: null })
  })
})

describe('clockSkew', () => {
  it('is 0 while the answer fits between question and answer, however slow the network is', () => {
    for (const now of [1_000, 5_000, 31_000]) expect(clockSkew(now, 1_000, 31_000)).toBe(0)
  })

  it('is what the delay cannot explain when one clock is ahead', () => {
    expect(clockSkew(9_000, 1_000, 2_000)).toBe(7_000)
    expect(clockSkew(400, 1_000, 2_000)).toBe(-600)
  })
})

describe('fetchSyncState', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('measures the clock from before the request to the arrival of the answer', async () => {
    vi.useFakeTimers({ now: body.now - 20_000 })
    const slow = async () => {
      vi.setSystemTime(body.now + 10_000)
      return json(200, body)
    }
    expect((await fetchSyncState(slow)).state?.skew).toBe(0)
    // The same answer within a second: this device is 9 s ahead.
    vi.setSystemTime(body.now + 9_000)
    expect((await fetchSyncState(slow)).state?.skew).toBe(-9_000)
  })

  it('sends the marker, cache no-store and a ?t= query', async () => {
    vi.useFakeTimers({ now: body.now })
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json(200, body))
    expect(await fetchSyncState(fetchFn)).toEqual({ status: 200, state: parsed })
    const [url, init] = fetchFn.mock.calls[0] as FetchCall
    expect(url).toMatch(/^\/__hub\/sync\/state\?t=\d+$/)
    expect(init.cache).toBe('no-store')
    expect(init.credentials).toBe('same-origin')
    expect((init.headers as Record<string, string>)[SYNC_MARKER_HEADER]).toBe('1')
    // With a list of what is never uploaded, also which one.
    await fetchSyncState(fetchFn, '0123456789abcdef')
    expect(fetchFn.mock.calls[1]?.[0]).toBe(`/__hub/sync/state?t=${body.now}&exclude=0123456789abcdef`)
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
    expect([200, 400, 401, 403, 404, 405, 410, 412, 429].some(isRetryableStatus)).toBe(false)
  })
})

describe('downloadSnapshot', () => {
  const answerWith = (chunks: Uint8Array[]) =>
    vi.fn(async (url: string, _init?: RequestInit) => {
      const idx = Number(new URL(url, 'https://page.example').searchParams.get('idx'))
      return new Response(chunks[idx] as Uint8Array<ArrayBuffer>, { status: 200 })
    })

  it('asks for every chunk with the marker and returns them once the whole matches', async () => {
    // The second chunk starts with U+FEFF, which a text decoder would drop.
    const snap = await snapshot(['{"a":"đ', '\uFEFFx', '"}'])
    const info = { ...latest, size: snap.size, checksum: snap.checksum, chunks: 3 }
    const fetchFn = answerWith(snap.chunks)
    expect(await downloadSnapshot(fetchFn, info)).toEqual(snap.chunks)
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([0, 1, 2].map((i) => `${SYNC_SNAPSHOT_PATH}?id=12&idx=${i}`))
    for (const [, init] of fetchFn.mock.calls) {
      expect(init).toMatchObject({ headers: { [SYNC_MARKER_HEADER]: '1' }, cache: 'no-store' })
    }
  })

  it('rejects a wrong byte, a missing part, a pruned snapshot and a network error', async () => {
    const snap = await snapshot(['aaa', 'bbb'])
    const info = { ...latest, size: snap.size, checksum: snap.checksum, chunks: 2 }
    const other = new TextEncoder().encode('bbc')
    await expect(downloadSnapshot(answerWith([snap.chunks[0] as Uint8Array, other]), info)).rejects.toThrow('checksum')
    await expect(downloadSnapshot(answerWith(snap.chunks), { ...info, chunks: 1 })).rejects.toThrow('checksum')
    await expect(downloadSnapshot(async () => json(404, {}), info)).rejects.toThrow('404')
    const offline = async () => {
      throw new TypeError('offline')
    }
    await expect(downloadSnapshot(offline, info)).rejects.toThrow('offline')
  })
})

describe('uploadSnapshot', () => {
  it('a one-chunk upload POSTs once with the marker, the full meta and the exact body bytes', async () => {
    const snap = await snapshot(['{"v":1,"đ":"ữ"}'])
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json(201, { v: 1, id: 13, previous: latest }))
    const result = await uploadSnapshot(fetchFn, snap, ids, { reason: 'start', keepalive: false, uploadId: 'u-1' })
    expect(result).toEqual({ ok: true, id: 13, duplicate: false, previous: latest })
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
      edited: false,
      reset: 2,
      reason: 'start',
    })
    expect(call[1].body).toBe(snap.chunks[0])
    await uploadSnapshot(fetchFn, { ...snap, edited: true }, ids, { reason: 'start', keepalive: false })
    expect(metaOf(fetchFn.mock.calls[1] as FetchCall).edited).toBe(true)
    const opts = { reason: 'start', keepalive: false } as const
    await uploadSnapshot(fetchFn, snap, ids, { ...opts, exclude: '0123456789abcdef' })
    await uploadSnapshot(fetchFn, snap, ids, { ...opts, exclude: '' })
    const [listed, unlisted] = fetchFn.mock.calls.slice(2).map((c) => metaOf(c as FetchCall))
    expect(listed?.exclude).toBe('0123456789abcdef')
    expect(unlisted).not.toHaveProperty('exclude')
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
        init && metaOf([_url, init]).idx === snap.chunks.length - 1
          ? json(201, { v: 1, id: 1, previous: null })
          : json(202, {}),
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
      return meta.idx < 2 ? json(202, { v: 1, received: meta.idx }) : json(201, { v: 1, id: 99, previous: null })
    })
    expect(await uploadSnapshot(fetchFn, snap, ids, { reason: 'interval', keepalive: false })).toEqual({
      ok: true,
      id: 99,
      duplicate: false,
      previous: null,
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
      return json(201, { v: 1, id: 5, previous: null })
    })
    expect(await uploadSnapshot(fetchFn, snap, ids, { reason: 'pagehide', keepalive: true })).toEqual({
      ok: true,
      id: 5,
      duplicate: false,
      previous: null,
    })
    expect(fetchFn.mock.calls.map((c) => (c as FetchCall)[1].keepalive)).toEqual([true, false])
  })

  it('401, 403, 404, 405, 410 and 412 return disable: true; 500 and network errors do not', async () => {
    const snap = await snapshot(['x'])
    for (const status of [401, 403, 404, 405, 410, 412]) {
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

  it('a 429 says how long the gate takes nothing, on any chunk', async () => {
    const snap = await snapshot(['aaa', 'bbb'])
    for (const [header, retryAfterMs] of [
      ['7200', 7_200_000],
      [null, 60_000],
      ['0', 60_000],
      ['Mon, 14 Dec 2026 00:00:00 GMT', 60_000],
    ] as const) {
      const answers = [
        json(202, {}),
        new Response('{}', { status: 429, headers: header ? { 'Retry-After': header } : {} }),
      ]
      const fetchFn = async () => answers.shift() as Response
      expect(await uploadSnapshot(fetchFn, snap, ids, { reason: 'interval', keepalive: false })).toEqual({
        ok: false,
        status: 429,
        disable: false,
        retryAfterMs,
      })
    }
  })

  it('a 200 duplicate returns ok with duplicate: true; a bad id or a 201 without previous is a failure', async () => {
    const snap = await snapshot(['x'])
    const dup = async () => json(200, { v: 1, id: 4, duplicate: true })
    expect(await uploadSnapshot(dup, snap, ids, { reason: 'start', keepalive: false })).toEqual({
      ok: true,
      id: 4,
      duplicate: true,
      previous: null,
    })
    for (const answer of [{ id: 's4', previous: null }, { id: 4 }, { id: 4, previous: { id: 3 } }]) {
      const bad = async () => json(201, { v: 1, ...answer })
      expect(await uploadSnapshot(bad, snap, ids, { reason: 'start', keepalive: false })).toEqual({
        ok: false,
        status: 201,
        disable: false,
      })
    }
  })

  it('the first fetch is issued synchronously', async () => {
    const snap = await snapshot(['x'])
    const fetchFn = vi.fn(async () => json(201, { v: 1, id: 1, previous: null }))
    const pending = uploadSnapshot(fetchFn, snap, ids, { reason: 'pagehide', keepalive: true })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    await pending
  })
})
