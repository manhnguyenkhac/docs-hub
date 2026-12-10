import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncEventDetail, SyncPushReason } from '../sync-protocol'
import { PayloadTooLargeError, SyncCodecError } from './codec'
import { createSyncLoop, MIN_PUSH_INTERVAL_MS, PREPARE_DEBOUNCE_MS, type SyncLoopDeps } from './loop'
import type { SyncMeta } from './meta'
import type { PreparedSnapshot } from './payload'
import type { UploadResult } from './transport'

interface UploadCall {
  checksum: string
  ids: { deviceId: string; baseVersion: number | null }
  reason: SyncPushReason
  keepalive: boolean
}

function setup(opts: { meta?: Partial<SyncMeta>; size?: number; chunks?: number } = {}) {
  let now = 1_000_000
  let content = 'v0'
  let visible = true
  let lsChanged = false
  let nextId = 10
  const events: SyncEventDetail[] = []
  const uploads: UploadCall[] = []
  let uploadResult: () => Promise<UploadResult> = async () => ({ ok: true, id: nextId++, duplicate: false })
  let prepareImpl: (gen: number) => Promise<PreparedSnapshot> = async (gen) => ({
    gen,
    createdAt: now,
    size: opts.size ?? 100,
    checksum: `sum-${content}`,
    chunks: Array.from({ length: opts.chunks ?? 1 }, () => new Uint8Array(1)),
    chunkChecksums: [],
  })
  const meta: SyncMeta = { deviceId: 'dev-a', lastPushed: null, baseVersion: null, ...opts.meta }
  const saved: Partial<SyncMeta>[] = []
  const deps: SyncLoopDeps = {
    prepare: vi.fn((gen: number) => prepareImpl(gen)),
    upload: vi.fn((snap, ids, reason, keepalive) => {
      uploads.push({ checksum: snap.checksum, ids: { ...ids }, reason, keepalive })
      return uploadResult()
    }),
    loadMeta: async () => structuredClone(meta),
    saveMeta: async (patch) => {
      saved.push(patch)
    },
    localStorageChanged: () => {
      const changed = lsChanged
      lsChanged = false
      return changed
    },
    isVisible: () => visible,
    now: () => now,
    emit: (detail) => events.push(detail),
  }
  const loop = createSyncLoop(deps)
  return {
    loop,
    deps,
    events,
    uploads,
    saved,
    write(next: string) {
      content = next
      loop.markDirty()
    },
    setContent(next: string) {
      content = next
    },
    advance(ms: number) {
      now += ms
      return vi.advanceTimersByTimeAsync(ms)
    },
    setVisible(value: boolean) {
      visible = value
    },
    setLsChanged() {
      lsChanged = true
    },
    failUploads(result: UploadResult | Error) {
      uploadResult = async () => {
        if (result instanceof Error) throw result
        return result
      }
    },
    setUploadResult(fn: (id: number) => Promise<UploadResult>) {
      uploadResult = () => fn(nextId++)
    },
    succeedUploads() {
      uploadResult = async () => ({ ok: true, id: nextId++, duplicate: false })
    },
    setPrepare(fn: (gen: number) => Promise<PreparedSnapshot>) {
      prepareImpl = fn
    },
    types: () => events.map((e) => e.type),
  }
}

const enabled = { enabled: true, latest: null }

describe('sync loop', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('start pushes the first snapshot (reason start) when the device never pushed', async () => {
    const t = setup()
    await t.loop.start(enabled)
    expect(t.uploads).toEqual([
      { checksum: 'sum-v0', ids: { deviceId: 'dev-a', baseVersion: null }, reason: 'start', keepalive: false },
    ])
    expect(t.types()).toEqual(['enabled', 'prepared', 'pushed'])
  })

  it('start emits unchanged when the checksum equals the last pushed one', async () => {
    const t = setup({ meta: { lastPushed: { checksum: 'sum-v0', id: 4 }, baseVersion: 4 } })
    await t.loop.start({
      enabled: true,
      latest: { id: 4, createdAt: 1, checksum: 'sum-v0', size: 1, deviceId: 'dev-a' },
    })
    expect(t.uploads).toEqual([])
    expect(t.events).toContainEqual({ type: 'unchanged', reason: 'start' })
  })

  it('start emits needs-restore and never uploads when another device pushed data this one has not seen', async () => {
    const latest = { id: 7, createdAt: 1, checksum: 'x', size: 1, deviceId: 'dev-b' }
    const fresh = setup()
    await fresh.loop.start({ enabled: true, latest })
    const behind = setup({ meta: { lastPushed: { checksum: 'sum-v0', id: 5 }, baseVersion: 5 } })
    await behind.loop.start({ enabled: true, latest })
    for (const t of [fresh, behind]) {
      expect(t.events).toContainEqual({ type: 'needs-restore', latestId: 7 })
      t.write('v1')
      await t.advance(PREPARE_DEBOUNCE_MS)
      await t.loop.flush('hidden')
      expect(t.uploads).toEqual([])
      expect(t.deps.prepare).not.toHaveBeenCalled()
    }
  })

  it('start pushes when the latest snapshot is the one this device is based on', async () => {
    const t = setup({ meta: { lastPushed: { checksum: 'old', id: 7 }, baseVersion: 7 } })
    await t.loop.start({ enabled: true, latest: { id: 7, createdAt: 1, checksum: 'old', size: 1, deviceId: 'dev-b' } })
    expect(t.uploads.map((u) => u.ids.baseVersion)).toEqual([7])
  })

  it('markDirty prepares 2 s after the last write (debounced) and emits prepared', async () => {
    const t = setup()
    await t.loop.start(enabled)
    vi.mocked(t.deps.prepare).mockClear()
    t.write('v1')
    await t.advance(1_000)
    t.write('v2')
    await t.advance(PREPARE_DEBOUNCE_MS - 1)
    expect(t.deps.prepare).not.toHaveBeenCalled()
    await t.advance(1)
    expect(t.deps.prepare).toHaveBeenCalledTimes(1)
    expect(t.events.at(-1)).toMatchObject({ type: 'prepared', checksum: 'sum-v2', changed: true })
  })

  it('tick uploads a changed snapshot only when 60 s have passed since the last attempt, and not while hidden', async () => {
    const t = setup()
    await t.loop.start(enabled)
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    await t.loop.tick()
    expect(t.uploads).toHaveLength(1)
    await t.advance(MIN_PUSH_INTERVAL_MS)
    t.setVisible(false)
    await t.loop.tick()
    expect(t.uploads).toHaveLength(1)
    t.setVisible(true)
    await t.loop.tick()
    expect(t.uploads.map((u) => [u.reason, u.checksum])).toEqual([
      ['start', 'sum-v0'],
      ['interval', 'sum-v1'],
    ])
  })

  it('tick marks dirty when localStorageChanged() is true', async () => {
    const t = setup()
    await t.loop.start(enabled)
    await t.advance(MIN_PUSH_INTERVAL_MS)
    t.setContent('direct-assignment')
    t.setLsChanged()
    await t.loop.tick()
    expect(t.uploads.at(-1)).toMatchObject({ reason: 'interval', checksum: 'sum-direct-assignment' })
  })

  it('flush sends a current prepared snapshot synchronously, with keepalive when small', async () => {
    const t = setup()
    await t.loop.start(enabled)
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    const pending = t.loop.flush('pagehide')
    expect(t.uploads).toHaveLength(2)
    expect(t.uploads[1]).toMatchObject({ reason: 'pagehide', keepalive: true, checksum: 'sum-v1' })
    await pending
    expect(t.events.at(-1)).toMatchObject({ type: 'pushed', reason: 'pagehide', keepalive: true })
  })

  it('flush reports keepalive false for a snapshot above 60 KB', async () => {
    const t = setup({ size: 60_001 })
    await t.loop.start(enabled)
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    await t.loop.flush('hidden')
    expect(t.events.at(-1)).toMatchObject({ type: 'pushed', reason: 'hidden', keepalive: false })
  })

  it('flush prepares again when a write happened after the last prepare', async () => {
    const t = setup()
    await t.loop.start(enabled)
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    t.write('v2')
    await t.loop.flush('hidden')
    expect(t.uploads.at(-1)).toMatchObject({ reason: 'hidden', checksum: 'sum-v2' })
    expect(t.uploads).toHaveLength(2)
  })

  it('flush twice (pagehide then hidden) uploads once', async () => {
    const t = setup()
    await t.loop.start(enabled)
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    const first = t.loop.flush('pagehide')
    const second = t.loop.flush('hidden')
    await Promise.all([first, second])
    await t.loop.flush('hidden')
    expect(t.uploads).toHaveLength(2)
    expect(t.events.at(-1)).toEqual({ type: 'unchanged', reason: 'hidden' })
  })

  it('flush sends a newer snapshot at once while an older upload is in flight, and keeps the newer as lastPushed', async () => {
    const t = setup()
    await t.loop.start(enabled)
    await t.advance(MIN_PUSH_INTERVAL_MS)
    const releases: (() => void)[] = []
    t.setUploadResult(
      (id) => new Promise<UploadResult>((resolve) => releases.push(() => resolve({ ok: true, id, duplicate: false }))),
    )
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    const interval = t.loop.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.uploads.map((u) => [u.reason, u.checksum])).toEqual([
      ['start', 'sum-v0'],
      ['interval', 'sum-v1'],
    ])

    t.setContent('v2')
    t.setLsChanged()
    const flushed = t.loop.flush('pagehide')
    await vi.advanceTimersByTimeAsync(0)
    // Sent without waiting for the interval upload, with keepalive.
    expect(t.uploads.at(-1)).toMatchObject({ reason: 'pagehide', checksum: 'sum-v2', keepalive: true })
    expect(t.uploads).toHaveLength(3)

    // The newer upload finishes first, the older one last: lastPushed stays on the newer snapshot.
    releases[1]?.()
    await flushed
    releases[0]?.()
    await interval
    expect(t.saved.at(-1)).toMatchObject({ lastPushed: { checksum: 'sum-v2' } })
    t.succeedUploads()
    await t.loop.flush('hidden')
    expect(t.events.at(-1)).toEqual({ type: 'unchanged', reason: 'hidden' })
    expect(t.uploads).toHaveLength(3)
  })

  it('an interval push waits for the upload in flight instead of running in parallel', async () => {
    const t = setup()
    const releases: (() => void)[] = []
    t.setUploadResult(
      (id) => new Promise<UploadResult>((resolve) => releases.push(() => resolve({ ok: true, id, duplicate: false }))),
    )
    const started = t.loop.start(enabled)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.uploads).toHaveLength(1)
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS + MIN_PUSH_INTERVAL_MS)
    const interval = t.loop.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.uploads).toHaveLength(1)
    releases[0]?.()
    await started
    await vi.advanceTimersByTimeAsync(0)
    expect(t.uploads.map((u) => u.checksum)).toEqual(['sum-v0', 'sum-v1'])
    releases[1]?.()
    await interval
  })

  it('flush with nothing changed emits unchanged', async () => {
    const t = setup()
    await t.loop.start(enabled)
    await t.loop.flush('hidden')
    expect(t.uploads).toHaveLength(1)
    expect(t.events.at(-1)).toEqual({ type: 'unchanged', reason: 'hidden' })
  })

  it('a disabling status emits disabled and stops all later uploads', async () => {
    const t = setup()
    t.failUploads({ ok: false, status: 403, disable: true })
    await t.loop.start(enabled)
    expect(t.events.at(-1)).toEqual({ type: 'disabled', status: 403 })
    t.succeedUploads()
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS + MIN_PUSH_INTERVAL_MS)
    await t.loop.tick()
    await t.loop.flush('hidden')
    expect(t.uploads).toHaveLength(1)
  })

  it('a 500 or network error emits failed and the next trigger retries', async () => {
    const t = setup()
    t.failUploads({ ok: false, status: 500, disable: false })
    await t.loop.start(enabled)
    expect(t.events.at(-1)).toEqual({ type: 'failed', reason: 'start', status: 500 })
    t.failUploads({ ok: false, status: 0, disable: false })
    await t.loop.flush('hidden')
    expect(t.events.at(-1)).toEqual({ type: 'failed', reason: 'hidden', status: null })
    t.succeedUploads()
    await t.loop.flush('hidden')
    expect(t.events.at(-1)).toMatchObject({ type: 'pushed', reason: 'hidden' })
    expect(t.uploads).toHaveLength(3)
  })

  it('an upload that throws emits failed and the loop keeps going', async () => {
    const t = setup()
    t.failUploads(new Error('boom'))
    await t.loop.start(enabled)
    expect(t.events.at(-1)).toEqual({ type: 'failed', reason: 'start', status: null, error: 'boom' })
  })

  it('PayloadTooLargeError emits too-large and SyncCodecError emits failed, without uploading', async () => {
    const t = setup()
    t.setPrepare(async () => {
      throw new PayloadTooLargeError(25_000_000)
    })
    await t.loop.start(enabled)
    expect(t.events.at(-1)).toEqual({ type: 'too-large', size: 25_000_000 })
    t.setPrepare(async () => {
      throw new SyncCodecError('cannot encode a value of type Error')
    })
    await t.loop.flush('hidden')
    expect(t.events.at(-1)).toEqual({
      type: 'failed',
      reason: 'hidden',
      status: null,
      error: 'cannot encode a value of type Error',
    })
    expect(t.uploads).toEqual([])
  })

  it('success saves lastPushed and baseVersion, and the next upload uses the new baseVersion', async () => {
    const t = setup()
    await t.loop.start(enabled)
    expect(t.saved).toEqual([{ lastPushed: { checksum: 'sum-v0', id: 10 }, baseVersion: 10 }])
    t.write('v1')
    await t.loop.flush('hidden')
    expect(t.uploads.map((u) => u.ids.baseVersion)).toEqual([null, 10])
    expect(t.saved.at(-1)).toEqual({ lastPushed: { checksum: 'sum-v1', id: 11 }, baseVersion: 11 })
  })
})
