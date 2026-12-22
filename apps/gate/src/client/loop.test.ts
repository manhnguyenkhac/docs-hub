import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncEventDetail, SyncPushReason, SyncSnapshotInfo } from '../sync-protocol'
import { PayloadTooLargeError, SyncCodecError } from './codec'
import {
  createSyncLoop,
  MIN_PUSH_INTERVAL_MS,
  OPENING_MS,
  PREPARE_DEBOUNCE_MS,
  PUSH_INTERVAL_PER_CHUNK_MS,
  type SyncLoopDeps,
} from './loop'
import { newSyncMeta, type PendingRestore, type SyncMeta } from './meta'
import type { NoticeKind } from './notice'
import type { PreparedSnapshot } from './payload'
import type { SyncState, UploadResult } from './transport'

interface UploadCall {
  checksum: string
  ids: { deviceId: string; baseVersion: number | null }
  reason: SyncPushReason
  keepalive: boolean
}

interface SetupOptions {
  meta?: Partial<SyncMeta>
  size?: number
  chunks?: number
  now?: number
  startedEmpty?: boolean
}

function setup(opts: SetupOptions = {}) {
  let now = opts.now ?? 1_000_000
  let userActive = true
  let sinceOpen = 0
  let content = 'v0'
  let visible = true
  let lsChanged = false
  let nextId = 10
  const events: SyncEventDetail[] = []
  const uploads: UploadCall[] = []
  /** `createdAt` of each upload. */
  const sentAt: number[] = []
  const notices: NoticeKind[] = []
  /** Order of what leads to a restore. */
  const steps: string[] = []
  const staged: PendingRestore[] = []
  let uploadResult: () => Promise<UploadResult> = async () => ({
    ok: true,
    id: nextId++,
    duplicate: false,
    previous: null,
  })
  let prepareImpl: (gen: number) => Promise<PreparedSnapshot> = async (gen) => ({
    gen,
    createdAt: now,
    size: opts.size ?? 100,
    checksum: `sum-${content}`,
    chunks: Array.from({ length: opts.chunks ?? 1 }, () => new Uint8Array(1)),
    chunkChecksums: [],
  })
  const meta: SyncMeta = { ...newSyncMeta(), deviceId: 'dev-a', ...opts.meta }
  const saved: Partial<SyncMeta>[] = []
  const deps: SyncLoopDeps = {
    prepare: vi.fn((gen: number) => prepareImpl(gen)),
    upload: vi.fn((snap, ids, reason, keepalive) => {
      uploads.push({ checksum: snap.checksum, ids: { ...ids }, reason, keepalive })
      sentAt.push(snap.createdAt)
      steps.push(`upload:${reason}`)
      return uploadResult()
    }),
    download: vi.fn(async () => {
      steps.push('download')
      return [new Uint8Array([7])]
    }),
    loadMeta: async () => structuredClone(meta),
    updateMeta: async (change) => {
      const patch = change(structuredClone(meta))
      Object.assign(meta, patch)
      saved.push(patch)
    },
    stageRestore: vi.fn(async (restore) => {
      steps.push('stage')
      staged.push(restore)
    }),
    cancelRestore: vi.fn(async () => {
      steps.push('cancel')
    }),
    reloadToRestore: vi.fn(() => {
      steps.push('reload')
    }),
    startedEmpty: async () => opts.startedEmpty ?? false,
    userActive: () => userActive,
    sinceOpen: () => sinceOpen,
    notify: (kind) => notices.push(kind),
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
    sentAt,
    notices,
    steps,
    staged,
    meta,
    saved,
    setUserActive(value: boolean) {
      userActive = value
    },
    setSinceOpen(ms: number) {
      sinceOpen = ms
    },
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
      uploadResult = async () => ({ ok: true, id: nextId++, duplicate: false, previous: null })
    },
    setPrepare(fn: (gen: number) => Promise<PreparedSnapshot>) {
      prepareImpl = fn
    },
    types: () => events.map((e) => e.type),
  }
}

const info = (snapshot: Partial<SyncSnapshotInfo>): SyncSnapshotInfo => ({
  id: 1,
  createdAt: 1,
  checksum: 'x',
  size: 1,
  chunks: 1,
  deviceId: 'dev-a',
  baseVersion: null,
  ...snapshot,
})
const stateOf = (latest: Partial<SyncSnapshotInfo> | null): SyncState => {
  const info = latest && {
    id: 1,
    createdAt: 1,
    checksum: 'x',
    size: 1,
    chunks: 1,
    deviceId: 'dev-a',
    baseVersion: null,
  }
  const full = info && { ...info, ...latest }
  return { enabled: true, skew: 0, hubPage: null, latest: full, history: full ? [full] : [] }
}
const enabled = stateOf(null)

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
    await t.loop.start(stateOf({ id: 4, checksum: 'sum-v0' }))
    expect(t.uploads).toEqual([])
    expect(t.events).toContainEqual({ type: 'unchanged', reason: 'start' })
  })

  it('start never pushes over data of another device that this one has not seen: it restores it and stops', async () => {
    const state = stateOf({ id: 7, createdAt: 700, checksum: 'sum-b', deviceId: 'dev-b' })
    const fresh = setup({ startedEmpty: true })
    fresh.setUserActive(false)
    fresh.write('seed')
    await fresh.loop.start(state)
    expect(fresh.staged[0]?.previous).toBeNull()
    const behind = setup({ meta: { lastPushed: { checksum: 'sum-v0', id: 5 }, baseVersion: 5 } })
    const basedOnOurs = stateOf({ ...state.latest, baseVersion: 5 })
    const history = [...basedOnOurs.history, info({ id: 5, checksum: 'sum-v0' })]
    await behind.loop.start({ ...basedOnOurs, history })
    expect(behind.staged[0]?.previous?.checksum).toBe('sum-v0')
    for (const t of [fresh, behind]) {
      expect(t.steps).toEqual(['download', 'stage', 'reload'])
      expect(t.staged[0]).toMatchObject({ id: 7, createdAt: 700, conflict: false, next: { checksum: 'sum-b' } })
      expect(t.events.at(-1)).toEqual({ type: 'restoring', id: 7, conflict: false })
      t.write('v1')
      await t.advance(PREPARE_DEBOUNCE_MS)
      await t.loop.flush('hidden')
      expect(t.uploads).toEqual([])
      expect(t.notices).toEqual([])
    }
  })

  it('start pushes when the latest snapshot is the one this device is based on', async () => {
    const t = setup({ meta: { lastPushed: { checksum: 'old', id: 7 }, baseVersion: 7 } })
    await t.loop.start(stateOf({ id: 7, checksum: 'old', deviceId: 'dev-b' }))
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

  it('waits longer between two pushes of a large snapshot, but not when the page is hidden', async () => {
    for (const [chunks, pause] of [
      [4, MIN_PUSH_INTERVAL_MS],
      [5, 5 * PUSH_INTERVAL_PER_CHUNK_MS],
      [81, 1_215_000],
    ] as const) {
      const t = setup({ chunks })
      await t.loop.start(enabled)
      t.write('v1')
      await t.advance(pause - 1)
      await t.loop.tick()
      expect(t.uploads).toHaveLength(1)
      await t.advance(1)
      await t.loop.tick()
      expect(t.uploads).toHaveLength(2)
      t.write('v2')
      await t.loop.flush('hidden')
      expect(t.uploads.map((u) => u.reason)).toEqual(['start', 'interval', 'hidden'])
    }
  })

  it('after a 429 nothing is sent until the gate takes uploads again; the data stays marked as unsent', async () => {
    const t = setup()
    await t.loop.start(enabled)
    t.write('v1')
    t.failUploads({ ok: false, status: 429, disable: false, retryAfterMs: 3_600_000 })
    await t.loop.flush('hidden')
    expect(t.events.at(-1)).toEqual({ type: 'failed', reason: 'hidden', status: 429 })
    t.succeedUploads()
    await t.advance(3_599_999)
    await t.loop.flush('hidden')
    await t.loop.tick()
    await t.loop.flush('pagehide')
    expect(t.uploads).toHaveLength(2)
    expect(t.meta).toMatchObject({ changedAt: 1_000_001, lastPushed: { checksum: 'sum-v0' } })
    await t.advance(1)
    await t.loop.tick()
    expect(t.uploads.at(-1)).toMatchObject({ reason: 'interval', checksum: 'sum-v1' })
    expect(t.meta).toMatchObject({ changedAt: null, lastPushed: { checksum: 'sum-v1' } })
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
      (id) =>
        new Promise<UploadResult>((resolve) =>
          releases.push(() => resolve({ ok: true, id, duplicate: false, previous: null })),
        ),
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
      (id) =>
        new Promise<UploadResult>((resolve) =>
          releases.push(() => resolve({ ok: true, id, duplicate: false, previous: null })),
        ),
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
    expect(t.saved).toEqual([
      { lastPushed: { checksum: 'sum-v0', id: 10 }, baseVersion: 10, baseCreatedAt: 1_000_000, changedAt: null },
    ])
    t.write('v1')
    await t.loop.flush('hidden')
    expect(t.uploads.map((u) => u.ids.baseVersion)).toEqual([null, 10])
    expect(t.saved.at(-1)).toEqual({
      lastPushed: { checksum: 'sum-v1', id: 11 },
      baseVersion: 11,
      baseCreatedAt: 1_000_001,
      changedAt: null,
    })
  })
})

describe('time of a change', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is saved with the first write and cleared by the upload that contains it', async () => {
    const t = setup()
    await t.loop.start(enabled)
    await t.advance(5_000)
    t.write('v1')
    expect(t.meta.changedAt).toBe(1_005_000)
    await t.advance(PREPARE_DEBOUNCE_MS)
    await t.loop.flush('hidden')
    expect(t.sentAt.at(-1)).toBe(1_005_000)
    expect(t.meta.changedAt).toBeNull()
  })

  it('a write made while the upload is running stays unsent', async () => {
    const t = setup()
    await t.loop.start(enabled)
    let release = () => {}
    t.setUploadResult(
      (id) =>
        new Promise<UploadResult>((resolve) => {
          release = () => resolve({ ok: true, id, duplicate: false, previous: null })
        }),
    )
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    const flushed = t.loop.flush('hidden')
    await t.advance(500)
    t.write('v2')
    release()
    await flushed
    expect(t.meta.changedAt).toBe(1_002_500)
  })

  it('is saved shortly after the last write, also while the gate cannot be reached', async () => {
    const t = setup()
    await t.loop.offline()
    t.write('v1')
    await t.advance(60_000)
    t.write('v2')
    await t.advance(PREPARE_DEBOUNCE_MS)
    expect(t.meta.changedAt).toBe(1_060_000)
    expect(t.deps.prepare).not.toHaveBeenCalled()
  })

  it('is the time of the write, not of the moment the gate answers', async () => {
    const t = setup({ meta: { baseVersion: 5, baseCreatedAt: 500 } })
    await t.loop.offline()
    t.write('v1')
    // localStorage still differs from what it was when the page opened.
    t.setLsChanged()
    await t.advance(3_600_000)
    const latest = info({ id: 7, createdAt: 2_000_000, deviceId: 'dev-b', baseVersion: 5 })
    await t.loop.start(stateOf(latest))
    expect(t.notices[0]).toBe('newer')
    expect(t.sentAt).toEqual([1_000_000])
  })

  it('what the app rewrites without the user never competes: createdAt of the base + 1', async () => {
    const t = setup({ meta: { lastPushed: { checksum: 'old', id: 7 }, baseVersion: 7, baseCreatedAt: 700 } })
    t.setUserActive(false)
    t.write('rewritten')
    await t.loop.start(stateOf({ id: 7, createdAt: 700, checksum: 'old' }))
    expect(t.sentAt).toEqual([701])
    expect(t.saved.some((patch) => patch.changedAt)).toBe(false)
  })

  it('a clock that is behind: a change still comes after the data it is based on', async () => {
    const base = { lastPushed: { checksum: 'old', id: 7 }, baseVersion: 7, baseCreatedAt: 9_000_000 }
    const t = setup({ meta: base, now: 1_000_000 })
    // Before the gate could be asked, so the difference between the clocks is not known yet.
    await t.loop.offline()
    t.write('v1')
    expect(t.meta.changedAt).toBe(9_000_001)
    const state = stateOf({ id: 7, createdAt: 9_000_000, checksum: 'old', deviceId: 'dev-b' })
    await t.loop.start({ ...state, skew: 8_500_000 })
    expect(t.sentAt[0]).toBeGreaterThan(9_000_000)
    // From now on changes are timed on the gate's clock.
    await t.advance(60_000)
    t.write('v2')
    expect(t.meta.changedAt).toBe(9_560_000)
    expect(t.meta.clockSkew).toBe(8_500_000)
  })

  it('a clock that is ahead does not make an older change win', async () => {
    const hour = 3_600_000
    const t = setup({ now: 1_000_000 + hour, meta: { baseVersion: 5, baseCreatedAt: 500 } })
    await t.loop.offline()
    t.write('v1') // 1_000_000 on the gate's clock
    await t.advance(100_000)
    const latest = info({ id: 7, createdAt: 1_050_000, checksum: 'sum-b', deviceId: 'dev-b', baseVersion: 5 })
    t.setUserActive(false)
    await t.loop.start({ ...stateOf(latest), skew: -hour })
    expect(t.uploads).toMatchObject([{ reason: 'archive', checksum: 'sum-v1' }])
    expect(t.sentAt).toEqual([1_000_000])
    expect(t.staged[0]).toMatchObject({ id: 7, conflict: true })
  })
})

describe('restore and conflicts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const latest = info({ id: 7, createdAt: 700_000, checksum: 'sum-b', deviceId: 'dev-b', baseVersion: 5 })
  const state: SyncState = { ...stateOf(latest), history: [latest, info({ id: 5, createdAt: 500, checksum: 'base' })] }
  const base = { lastPushed: { checksum: 'base', id: 5 }, baseVersion: 5, baseCreatedAt: 500 }
  const unsent = { ...base, changedAt: 600_000 }

  it('an older change of this device is uploaded to the history before anything is staged', async () => {
    const t = setup({ meta: unsent })
    await t.loop.start(state)
    expect(t.steps).toEqual(['download', 'upload:archive', 'stage', 'reload'])
    expect(t.uploads[0]).toMatchObject({ checksum: 'sum-v0', ids: { baseVersion: 5 }, keepalive: false })
    expect(t.sentAt).toEqual([600_000])
    expect(t.staged[0]).toMatchObject({ id: 7, conflict: true, previous: { checksum: 'sum-v0' } })
  })

  it('data without a known change time is archived as older than the latest', async () => {
    const t = setup()
    const createdAt = Date.UTC(2026, 11, 1)
    await t.loop.start(stateOf({ ...latest, createdAt }))
    expect(t.steps).toEqual(['download', 'upload:archive', 'stage', 'reload'])
    expect(t.sentAt).toEqual([createdAt - 1])
  })

  it('what the app created on a device without data is sent with the lowest time, also when the first try failed', async () => {
    const first = setup({ startedEmpty: true })
    first.setUserActive(false)
    first.write('seed')
    first.failUploads({ ok: false, status: 500, disable: false })
    await first.loop.start(enabled)
    expect(first.meta).toMatchObject({ fresh: true, baseVersion: null, changedAt: null })
    const later = setup({ meta: first.meta })
    await later.loop.start(enabled)
    expect([...first.sentAt, ...later.sentAt]).toEqual([1, 1])
    // The first change by the user, also one made before the gate could be reached, gets its real time.
    for (const edit of ['before', 'after'] as const) {
      const t = setup({ startedEmpty: true })
      if (edit === 'before') t.write('typed')
      await t.loop.start(enabled)
      if (edit === 'after') t.write('typed')
      await t.loop.flush('hidden')
      expect(t.sentAt.at(-1)).toBe(1_000_000)
    }
  })

  it('knows on the next visit that the app started from nothing, even if the first one ended before the gate answered', async () => {
    const first = setup({ startedEmpty: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(first.meta.fresh).toBe(true)
    // Not when the device has synced before: then the user emptied the storage.
    const emptied = setup({ startedEmpty: true, meta: { baseVersion: 5 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(emptied.meta.fresh).toBe(false)
  })

  it('data is no longer the app’s own once the user wrote something, or once nobody watches', async () => {
    const typed = setup({ startedEmpty: true })
    typed.setUserActive(false)
    typed.write('seed')
    await vi.advanceTimersByTimeAsync(0)
    expect(typed.meta.fresh).toBe(true)
    typed.setUserActive(true)
    typed.write('typed before the gate answered')
    await vi.advanceTimersByTimeAsync(0)
    expect(typed.meta).toMatchObject({ fresh: false, changedAt: null })

    const viewer = setup({ startedEmpty: true })
    viewer.loop.disable()
    await vi.advanceTimersByTimeAsync(0)
    expect(viewer.meta.fresh).toBe(false)

    const signedOut = setup({ startedEmpty: true })
    signedOut.failUploads({ ok: false, status: 401, disable: true })
    await signedOut.loop.start(enabled)
    expect(signedOut.meta.fresh).toBe(false)
  })

  it('data that was there before the first sync counts as changed now', async () => {
    const t = setup()
    const seed = info({ id: 7, createdAt: 1, deviceId: 'dev-b' })
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: seed }))
    await t.loop.start(stateOf(seed))
    expect(t.steps).toEqual(['upload:start'])
    expect(t.sentAt).toEqual([1_000_000])
    expect(t.meta.fresh).toBe(false)
    expect(t.notices).toEqual([])
  })

  it('a newer change of this device is pushed, and the user is told that the other version lost', async () => {
    const t = setup({ meta: { ...base, changedAt: 800_000 } })
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: latest }))
    await t.loop.start(state)
    expect(t.steps).toEqual(['upload:start'])
    expect(t.sentAt).toEqual([800_000])
    expect(t.events).toContainEqual({ type: 'conflict', winner: 'local' })
    expect(t.notices).toEqual(['kept'])
  })

  for (const [what, result] of [
    ['rejected', { ok: false, status: 500, disable: false }],
    ['refused for today', { ok: false, status: 429, disable: false, retryAfterMs: 3_600_000 }],
    ['lost', new Error('offline')],
  ] as const) {
    it(`nothing is replaced when the upload to the history is ${what}`, async () => {
      const t = setup({ meta: unsent })
      t.failUploads(result)
      await t.loop.start(state)
      expect(t.deps.stageRestore).not.toHaveBeenCalled()
      expect(t.deps.reloadToRestore).not.toHaveBeenCalled()
      expect(t.notices).toEqual(['failed'])
      expect(t.meta.changedAt).toBe(600_000)
    })
  }

  it('a failed download changes nothing; afterwards only a change by the user is pushed', async () => {
    const t = setup({ meta: base })
    vi.mocked(t.deps.download).mockRejectedValue(new Error('checksum'))
    await t.loop.start(state)
    expect(t.steps).toEqual([])
    expect(t.notices).toEqual(['failed'])
    t.setUserActive(false)
    t.write('rewritten by the app')
    await t.loop.flush('hidden')
    expect(t.uploads).toEqual([])
    t.setUserActive(true)
    t.write('by the user')
    await t.loop.flush('hidden')
    expect(t.uploads).toMatchObject([{ checksum: 'sum-by the user', ids: { baseVersion: 5 } }])
  })

  it('a reload that cannot be prepared takes the staged restore back', async () => {
    const t = setup({ meta: base })
    vi.mocked(t.deps.reloadToRestore).mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    await t.loop.start(state)
    expect(t.steps).toEqual(['download', 'upload:archive', 'stage', 'cancel'])
    expect(t.notices).toEqual(['failed'])
  })

  it('the page load after a restore never restores again, whatever the app rewrites and the gate answers', async () => {
    const t = setup({ meta: { ...base, restored: { ok: true, conflict: false } } })
    t.setUserActive(false)
    t.write('rewritten by the app')
    await t.loop.start(state)
    expect(t.events).toContainEqual({ type: 'restored', ok: true, conflict: false })
    expect(t.events).toContainEqual({ type: 'needs-restore', latestId: 7 })
    expect(t.steps).toEqual([])
    expect(t.notices).toEqual([])
    expect(t.meta.restored).toBeNull()
  })

  it('tells the user what a restore did', async () => {
    const ofRestore = async (restored: SyncMeta['restored']) => {
      const t = setup({ meta: { ...base, restored } })
      await t.loop.start(stateOf({ id: 5, createdAt: 500, checksum: 'base' }))
      return t.notices
    }
    expect(await ofRestore({ ok: true, conflict: true })).toEqual(['replaced'])
    expect(await ofRestore({ ok: true, conflict: false })).toEqual([])
    expect(await ofRestore({ ok: false, conflict: false })).toEqual(['failed'])
  })

  it('a change made during the download is archived too, and counts as a conflict', async () => {
    const t = setup({ meta: base })
    t.setContent('base')
    vi.mocked(t.deps.download).mockImplementation(async () => {
      t.steps.push('download')
      t.write('typed meanwhile')
      return [new Uint8Array([7])]
    })
    await t.loop.start({ ...state, history: [latest, info({ id: 5, createdAt: 500, checksum: 'sum-base' })] })
    expect(t.steps).toEqual(['download', 'upload:archive', 'stage', 'reload'])
    expect(t.uploads[0]?.checksum).toBe('sum-typed meanwhile')
    expect(t.staged[0]).toMatchObject({ conflict: true, previous: { checksum: 'sum-typed meanwhile' } })
  })

  it('a change made while the restore is being staged cancels it and starts over', async () => {
    const t = setup({ meta: base })
    vi.mocked(t.deps.stageRestore).mockImplementationOnce(async () => {
      t.steps.push('stage')
      t.write('typed meanwhile')
    })
    await t.loop.start(state)
    expect(t.steps).toEqual(['download', 'upload:archive', 'stage', 'cancel', 'upload:archive', 'stage', 'reload'])
    expect(t.uploads.map((u) => u.checksum)).toEqual(['sum-v0', 'sum-typed meanwhile'])
  })

  it('a user who keeps typing is never interrupted', async () => {
    const t = setup({ meta: base })
    vi.mocked(t.deps.stageRestore).mockImplementation(async () => t.write(`key ${t.uploads.length}`))
    await t.loop.start(state)
    expect(t.deps.reloadToRestore).not.toHaveBeenCalled()
    expect(t.deps.cancelRestore).toHaveBeenCalledTimes(3)
    expect(t.notices).toEqual(['failed'])
  })

  it('a page in use for a while is not reloaded: the user is told, and an idle one is', async () => {
    const busy = setup({ meta: base })
    await busy.loop.offline()
    await busy.loop.start(state)
    expect(busy.steps).toEqual([])
    expect(busy.notices).toEqual(['newer'])
    expect(busy.events).toContainEqual({ type: 'needs-restore', latestId: 7 })

    const idle = setup({ meta: base })
    idle.setUserActive(false)
    idle.setSinceOpen(OPENING_MS)
    await idle.loop.start(state)
    expect(idle.steps.at(-1)).toBe('reload')
  })

  it('a change made while the page is opening does not beat the newer data; one made offline does', async () => {
    const opening = setup({ meta: base })
    opening.write('a tap on the old data')
    await opening.loop.start(state)
    expect(opening.uploads).toMatchObject([{ reason: 'archive', checksum: 'sum-a tap on the old data' }])
    expect(opening.staged[0]?.conflict).toBe(true)

    const offline = setup({ meta: base })
    await offline.loop.offline()
    offline.write('an hour of work')
    offline.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: latest }))
    await offline.loop.start(state)
    expect(offline.uploads).toMatchObject([{ reason: 'start', checksum: 'sum-an hour of work' }])
    expect(offline.notices).toEqual(['kept'])
  })

  it('a change made while opening is pushed as a change once the gate says nothing is newer', async () => {
    const t = setup({ meta: base })
    t.write('early')
    await t.loop.start(stateOf({ id: 5, createdAt: 500, checksum: 'base' }))
    expect(t.sentAt).toEqual([1_000_000])
    expect(t.meta.changedAt).toBeNull()
  })

  it('data that cannot be read is neither replaced nor pushed', async () => {
    const t = setup({ meta: base })
    t.setPrepare(async () => {
      throw new SyncCodecError('cannot encode a value of type Error')
    })
    await t.loop.start(state)
    expect(t.steps).toEqual([])
    expect(t.events).toContainEqual({ type: 'needs-restore', latestId: 7 })
  })

  describe('another device pushed while this page was open', () => {
    const other = info({ id: 8, createdAt: 1_030_000, deviceId: 'dev-b', baseVersion: 5 })
    const open = async () => {
      const t = setup({ meta: base })
      t.setContent('base')
      await t.loop.start(stateOf({ id: 5, createdAt: 500, checksum: 'sum-base' }))
      t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: other }))
      return t
    }

    it('a newer change here replaces it, with a notice', async () => {
      const t = await open()
      await t.advance(60_000)
      t.write('v1')
      await t.loop.flush('hidden')
      expect(t.events).toContainEqual({ type: 'conflict', winner: 'local' })
      expect(t.notices).toEqual(['kept'])
    })

    it('an older change here loses: the user is told, and only a new change is pushed after that', async () => {
      const t = await open()
      await t.advance(10_000)
      t.write('v1')
      await t.advance(50_000)
      await t.loop.flush('hidden')
      expect(t.events).toContainEqual({ type: 'conflict', winner: 'remote' })
      expect(t.events).toContainEqual({ type: 'needs-restore', latestId: 8 })
      expect(t.notices).toEqual(['newer'])
      const sent = t.uploads.length
      t.setUserActive(false)
      t.write('timer of the app')
      await t.loop.flush('hidden')
      expect(t.uploads).toHaveLength(sent)
      t.setUserActive(true)
      t.write('v2')
      await t.loop.flush('hidden')
      expect(t.uploads).toHaveLength(sent + 1)
      expect(t.notices).toEqual(['newer', 'kept'])
    })

    it('no notice when only one side was changed by the user', async () => {
      const t = await open()
      t.setUserActive(false)
      t.write('timer of the app')
      await t.loop.flush('hidden')
      expect(t.notices).toEqual([])

      const u = await open()
      const rewritten = { ...other, createdAt: 501 }
      u.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: rewritten }))
      u.write('v1')
      await u.loop.flush('hidden')
      expect(u.notices).toEqual([])
    })
  })
})
