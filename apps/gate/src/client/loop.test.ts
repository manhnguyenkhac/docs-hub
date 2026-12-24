import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SYNC_EXCLUDE_CHANGED_STATUS,
  type SyncEventDetail,
  type SyncPushReason,
  type SyncSnapshotInfo,
} from '../sync-protocol'
import { PayloadTooLargeError, SyncCodecError } from './codec'
import {
  APP_PUSH_INTERVAL_MS,
  createSyncLoop,
  MIN_PUSH_INTERVAL_MS,
  OPENING_MS,
  OWNER_WRITE_MS,
  PREPARE_DEBOUNCE_MS,
  PUSH_INTERVAL_PER_CHUNK_MS,
  RECONCILE_INTERVAL_MS,
  STATE_MAX_AGE_MS,
  type SyncLoopDeps,
} from './loop'
import { MAX_RESTORE_TRIES, newSyncMeta, type PendingRestore, type SyncMeta } from './meta'
import type { NoticeKind } from './notice'
import type { PreparedSnapshot } from './payload'
import type { SyncState, UploadIds, UploadResult } from './transport'

interface UploadCall {
  checksum: string
  ids: UploadIds
  edited: boolean | undefined
  reason: SyncPushReason
  keepalive: boolean
}

interface SetupOptions {
  meta?: Partial<SyncMeta>
  size?: number
  chunks?: number
  now?: number
  startedEmpty?: boolean
  /** Something is on the device that only the page's list keeps there. */
  hasExcluded?: boolean
  restoreTries?: number
  /** Metadata shared with another tab of the same device. */
  sharedMeta?: SyncMeta
}

function setup(opts: SetupOptions = {}) {
  let now = opts.now ?? 1_000_000
  /** When the owner last touched the page; null: not since it loaded. */
  let lastInput: number | null = now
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
    // No key and no record left.
    ...(content === '' ? { empty: true } : {}),
  })
  const meta: SyncMeta = opts.sharedMeta ?? { ...newSyncMeta(), deviceId: 'dev-a', ...opts.meta }
  /** What the gate answers when the loop asks again. */
  let answer: { status: number; state: SyncState | null } = { status: 200, state: stateOf(null) }
  const saved: Partial<SyncMeta>[] = []
  const deps: SyncLoopDeps = {
    prepare: vi.fn((gen: number) => prepareImpl(gen)),
    upload: vi.fn((snap, ids, reason, keepalive) => {
      uploads.push({ checksum: snap.checksum, ids: { ...ids }, edited: snap.edited, reason, keepalive })
      sentAt.push(snap.createdAt)
      steps.push(`upload:${reason}`)
      return uploadResult()
    }),
    download: vi.fn(async () => {
      steps.push('download')
      return [new Uint8Array([7])]
    }),
    fetchState: vi.fn(async () => answer),
    prepareNothing: async () => ({ ...(await prepareImpl(0)), checksum: 'sum-nothing', empty: true }),
    restoreTries: opts.restoreTries ?? 0,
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
    hasExcluded: async () => opts.hasExcluded ?? false,
    sinceInput: () => (lastInput === null ? Number.POSITIVE_INFINITY : now - lastInput),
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
    /** The owner has not touched the page since it loaded. */
    neverUsed() {
      lastInput = null
    },
    touch() {
      lastInput = now
    },
    setAnswer(state: SyncState | null, status = 200) {
      answer = { status, state }
    },
    setSinceOpen(ms: number) {
      sinceOpen = ms
    },
    /** A change by the owner. */
    write(next: string) {
      content = next
      lastInput = now
      loop.markDirty()
    },
    /** The app writes by itself, long after the owner last did something. */
    appWrite(next: string) {
      content = next
      if (lastInput !== null) lastInput = Math.min(lastInput, now - OWNER_WRITE_MS - 1)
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
  return { enabled: true, skew: 0, hubPage: null, reset: 0, latest: full, history: full ? [full] : [] }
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
      {
        checksum: 'sum-v0',
        ids: { deviceId: 'dev-a', baseVersion: null, reset: 0 },
        edited: true,
        reason: 'start',
        keepalive: false,
      },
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
    fresh.neverUsed()
    fresh.appWrite('seed')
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
    const t = setup({ meta: { lastPushed: { checksum: 'old', id: 7 }, baseVersion: 7, baseCreatedAt: 1 } })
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

  it('waits longer between two pushes of a large snapshot, also when the page is hidden again and again', async () => {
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
      expect(t.uploads.map((u) => u.reason)).toEqual(['start', 'interval', ...(chunks === 4 ? ['hidden'] : [])])
      // Still unsent, for the next visible moment, the next hiding or the next visit.
      expect(t.meta.changedAt === null).toBe(chunks === 4)
      await t.advance(pause)
      await t.loop.flush('pagehide')
      expect(t.uploads.at(-1)?.checksum).toBe('sum-v2')
      expect(t.uploads).toHaveLength(3)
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
    // Made at the same moment as the base; the upload goes above it all the same.
    expect(t.meta).toMatchObject({ changedAt: 1_000_000, lastPushed: { checksum: 'sum-v0' } })
    expect(t.sentAt.at(-1)).toBe(1_000_001)
    await t.advance(1)
    await t.loop.tick()
    expect(t.uploads.at(-1)).toMatchObject({ reason: 'interval', checksum: 'sum-v1' })
    expect(t.meta).toMatchObject({ changedAt: null, lastPushed: { checksum: 'sum-v1' } })
  })

  it('tick marks dirty when localStorageChanged() is true', async () => {
    const t = setup()
    await t.loop.start(enabled)
    await t.advance(MIN_PUSH_INTERVAL_MS)
    t.touch()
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

  it('tells the owner that data of an unknown kind is not copied, but not about an upload that fails', async () => {
    const t = setup()
    t.setPrepare(async () => {
      throw new SyncCodecError('cannot encode a value of type Error')
    })
    await t.loop.start(enabled)
    await t.loop.flush('hidden')
    expect(t.notices).toEqual(['unsupported'])

    const failing = setup()
    failing.failUploads(new Error('boom'))
    await failing.loop.start(enabled)
    expect(failing.notices).toEqual([])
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
    // Once per page load, whatever stops it next.
    expect(t.notices).toEqual(['large'])
  })

  it('success saves lastPushed and baseVersion, and the next upload uses the new baseVersion', async () => {
    const t = setup()
    await t.loop.start(enabled)
    expect(t.saved.filter((patch) => Object.keys(patch).length > 0)).toEqual([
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
    t.neverUsed()
    t.appWrite('rewritten')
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
    // The device's own time until the gate says how wrong it is.
    expect(t.meta.changedAt).toBe(1_000_000)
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
    t.neverUsed()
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
    first.neverUsed()
    first.appWrite('seed')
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
    typed.neverUsed()
    typed.appWrite('seed')
    await vi.advanceTimersByTimeAsync(0)
    expect(typed.meta.fresh).toBe(true)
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
    t.neverUsed()
    t.appWrite('rewritten by the app')
    await t.loop.flush('hidden')
    expect(t.uploads).toEqual([])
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
    t.neverUsed()
    t.appWrite('rewritten by the app')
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
    idle.neverUsed()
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

  it('a change made while opening beats what an app wrote by itself on another device', async () => {
    const rewritten = info({ id: 7, createdAt: 502, checksum: 'sum-rewritten', deviceId: 'dev-b', baseVersion: 6 })
    // Also on a device whose clock is behind.
    for (const now of [1_000_000, 10]) {
      const t = setup({ now, meta: base })
      t.write('early')
      t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: rewritten }))
      await t.loop.start(stateOf(rewritten))
      expect(t.uploads).toMatchObject([{ reason: 'start', edited: true }])
      expect(t.sentAt).toEqual([Math.max(now, 503)])
      // Nobody's change was replaced.
      expect(t.notices).toEqual([])
      expect(t.meta).toMatchObject({ changedAt: null, baseVersion: 10 })
    }
  })

  it('the time of a change made while opening is saved as soon as the gate has answered', async () => {
    const t = setup({ meta: { ...base, changedAt: 600 } })
    t.write('early')
    t.failUploads(new Error('network'))
    await t.loop.start(stateOf({ id: 5, createdAt: 500, checksum: 'base' }))
    expect(t.meta.changedAt).toBe(1_000_000)
  })

  it('goes on from its own upload that was never confirmed, also when others have built on it since', async () => {
    const sent = info({ id: 6, createdAt: 600, checksum: 'sum-sent', baseVersion: 5 })
    const others = info({ id: 7, createdAt: 601, checksum: 'sum-others', deviceId: 'dev-b', baseVersion: 6 })
    const t = setup({ meta: { ...base, changedAt: 600 } })
    t.neverUsed()
    t.setContent('sent')
    await t.loop.start({ ...stateOf(others), history: [others, sent, info({ id: 5, createdAt: 500 })] })
    expect(t.steps).toEqual(['download', 'stage', 'reload'])
    expect(t.staged[0]).toMatchObject({ id: 7, conflict: false })
    expect(t.meta).toMatchObject({ lastPushed: { checksum: 'sum-sent', id: 6 }, baseVersion: 6, changedAt: null })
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

    it('a change here made at the very time of the other one replaces it: the gate puts the later upload first', async () => {
      const t = await open()
      await t.advance(30_000)
      t.write('v1')
      await t.loop.flush('hidden')
      expect(t.sentAt).toEqual([other.createdAt])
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
      t.neverUsed()
      t.appWrite('timer of the app')
      await t.loop.flush('hidden')
      expect(t.uploads).toHaveLength(sent)
      t.write('v2')
      await t.loop.flush('hidden')
      expect(t.uploads).toHaveLength(sent + 1)
      expect(t.notices).toEqual(['newer', 'kept'])
    })

    it('no notice when only one side was changed by the user', async () => {
      const t = await open()
      t.neverUsed()
      t.appWrite('timer of the app')
      t.setVisible(false)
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

describe('whose write it is', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const T = Date.UTC(2026, 11, 1)
  const synced = { lastPushed: { checksum: 'sum-v0', id: 5 }, baseVersion: 5, baseCreatedAt: T - 1_000 }
  const own = info({ id: 5, createdAt: T - 1_000, checksum: 'sum-v0' })
  const open = async (opts: SetupOptions = {}) => {
    const t = setup({ now: T, meta: synced, ...opts })
    await t.loop.start(stateOf(own))
    t.setAnswer(stateOf(own))
    return t
  }

  it('a write counts as the owner’s up to 10 s after he did something; the check of localStorage looks back further', async () => {
    const t = await open()
    t.touch()
    await t.advance(OWNER_WRITE_MS)
    t.setContent('saved after a moment')
    t.loop.markDirty()
    expect(t.meta.changedAt).toBe(T + OWNER_WRITE_MS)

    const late = await open()
    late.touch()
    await late.advance(OWNER_WRITE_MS + 1)
    late.setContent('a timer')
    late.loop.markDirty()
    expect(late.meta.changedAt).toBeNull()

    const unseen = await open()
    unseen.touch()
    await unseen.advance(OWNER_WRITE_MS + RECONCILE_INTERVAL_MS)
    unseen.setContent('written around the patched methods')
    unseen.setLsChanged()
    await unseen.loop.tick()
    expect(unseen.uploads).toMatchObject([{ edited: true }])
    expect(unseen.sentAt).toEqual([T + OWNER_WRITE_MS + RECONCILE_INTERVAL_MS])
  })

  it('the stale tab: what an app saves by itself is neither pushed over nor after the edit of another device', async () => {
    const t = await open()
    const phone = info({ id: 8, createdAt: T + 3_600_000, checksum: 'sum-phone', deviceId: 'dev-b', baseVersion: 5 })
    t.setAnswer({ ...stateOf(phone), history: [phone, own] })
    for (let minute = 0; minute < 480; minute++) {
      await t.advance(60_000)
      t.appWrite(`last seen ${minute}`)
      await t.advance(PREPARE_DEBOUNCE_MS)
      await t.loop.tick()
    }
    expect(t.uploads).toEqual([])
    expect(t.notices).toEqual(['newer'])
    expect(t.events).toContainEqual({ type: 'needs-restore', latestId: 8 })
    // What the owner writes there is never lost; here it is the newer change.
    t.write('typed on the laptop')
    await t.loop.flush('hidden')
    expect(t.uploads).toMatchObject([{ checksum: 'sum-typed on the laptop', edited: true }])
  })

  it('sends what only the app wrote every 15 minutes, marked as such, and just above its base', async () => {
    const t = await open()
    t.setUploadResult(async (id) => {
      t.setAnswer(stateOf({ id, createdAt: t.sentAt.at(-1), checksum: t.uploads.at(-1)?.checksum }))
      return { ok: true, id, duplicate: false, previous: null }
    })
    for (let i = 1; i <= 30; i++) {
      await t.advance(60_000)
      t.appWrite(`autosave ${i}`)
      await t.advance(PREPARE_DEBOUNCE_MS)
      await t.loop.tick()
    }
    // After 1 minute and after 16: this takes 31.
    expect(t.uploads).toHaveLength(2)
    expect(t.uploads.every((u) => u.edited === false)).toBe(true)
    expect(t.sentAt).toEqual(t.sentAt.map((_, i) => T - 999 + i))
  })

  it('asks the gate again before a push when its last answer is older than a minute, and only then', async () => {
    const t = await open()
    t.write('v1')
    await t.advance(PREPARE_DEBOUNCE_MS)
    await t.loop.tick()
    expect(t.deps.fetchState).not.toHaveBeenCalled()
    expect(t.uploads).toHaveLength(1)
    await t.advance(STATE_MAX_AGE_MS)
    await t.loop.tick()
    // Nothing to send: nothing to ask.
    expect(t.deps.fetchState).not.toHaveBeenCalled()
    t.write('v2')
    await t.advance(PREPARE_DEBOUNCE_MS)
    await t.loop.tick()
    expect(t.deps.fetchState).toHaveBeenCalledTimes(1)
    expect(t.uploads).toHaveLength(2)
  })

  it('an unanswered question is asked again a minute later, and nothing is pushed until then', async () => {
    const t = await open()
    t.setAnswer(null, 0)
    await t.advance(STATE_MAX_AGE_MS)
    t.write('v1')
    for (let i = 0; i < 12; i++) {
      await t.advance(RECONCILE_INTERVAL_MS)
      await t.loop.tick()
    }
    expect(t.uploads).toEqual([])
    expect(t.deps.fetchState).toHaveBeenCalledTimes(2)
    t.setAnswer(stateOf(own))
    await t.advance(STATE_MAX_AGE_MS)
    await t.loop.tick()
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v1', edited: true }])
  })

  it('an answer that turns sync off ends it, for a page that is open as well', async () => {
    for (const [state, status] of [
      [null, 401],
      [{ ...enabled, enabled: false }, 200],
    ] as const) {
      const t = await open()
      t.setAnswer(state, status)
      await t.loop.show()
      expect(t.events.at(-1)).toEqual({ type: 'disabled', status })
      t.write('v1')
      await t.loop.flush('hidden')
      expect(t.uploads).toEqual([])
      // Dated all the same: the next visit must not take it for something the app wrote.
      expect(t.meta.changedAt).toBe(T)
    }
  })

  it('asks when the page becomes visible again, once, and tells the owner once about each newer version', async () => {
    const t = await open()
    const phone = info({ id: 8, createdAt: T + 10, checksum: 'sum-phone', deviceId: 'dev-b', baseVersion: 5 })
    t.setAnswer({ ...stateOf(phone), history: [phone, own] })
    t.setVisible(false)
    await t.loop.show()
    expect(t.deps.fetchState).not.toHaveBeenCalled()
    t.setVisible(true)
    await Promise.all([t.loop.show(), t.loop.show()])
    expect(t.deps.fetchState).toHaveBeenCalledTimes(1)
    await t.loop.show()
    expect(t.notices).toEqual(['newer'])
    const again = { ...phone, id: 9, createdAt: T + 20, checksum: 'sum-phone-2', baseVersion: 8 }
    t.setAnswer({ ...stateOf(again), history: [again, phone, own] })
    await t.loop.show()
    expect(t.notices).toEqual(['newer', 'newer'])
    expect(t.uploads).toEqual([])
  })

  it('an upload that began while the gate was asked is not taken for another device’s', async () => {
    const t = await open()
    let answer = () => {}
    vi.mocked(t.deps.fetchState).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ status: 200, state: stateOf(own) })
        }),
    )
    const asked = t.loop.show()
    await vi.advanceTimersByTimeAsync(0)
    t.write('v1')
    await t.loop.flush('hidden')
    answer()
    await asked
    expect(t.meta.baseVersion).toBe(10)
    expect(t.notices).toEqual([])
    expect(t.types()).not.toContain('needs-restore')
  })

  it('empty storage is nobody’s work unless the owner emptied it: then it is a change like any other', async () => {
    const empty = (gen: number) => ({
      gen,
      createdAt: 0,
      size: 1,
      checksum: 'sum-empty',
      chunks: [new Uint8Array(1)],
      chunkChecksums: [],
      empty: true,
    })
    for (const changedAt of [null, T]) {
      const t = setup({ now: T, meta: { changedAt } })
      t.setPrepare(async (gen) => empty(gen))
      await t.loop.start(enabled)
      // A browser that deletes the data deletes the change time with it; only the owner leaves one.
      expect(t.sentAt).toEqual([changedAt ?? 1])
      expect(t.uploads[0]?.edited).toBe(changedAt !== null)
    }
    // And real data replaces it without keeping it or telling anybody.
    const t = setup({ now: T })
    t.setPrepare(async (gen) => empty(gen))
    await t.loop.start(stateOf({ id: 8, createdAt: T - 1, deviceId: 'dev-b' }))
    expect(t.steps).toEqual(['download', 'stage', 'reload'])
    expect(t.staged[0]?.conflict).toBe(false)
  })

  it('the owner deleting the last of the data is a change: it gets its time, is marked, and stays unsent until sent', async () => {
    const t = await open()
    await t.advance(60_000)
    t.write('')
    await t.loop.flush('hidden')
    expect(t.uploads).toMatchObject([{ checksum: 'sum-', edited: true }])
    expect(t.sentAt).toEqual([T + 60_000])
    expect(t.meta).toMatchObject({ changedAt: null, baseVersion: 10, baseCreatedAt: T + 60_000 })
  })

  it('a clock set back while offline: the change keeps its own time, corrected once the gate is reached', async () => {
    const HOUR = 3_600_000
    // Right when it last synced; now an hour behind. The owner changes something at T + 60 s, the phone at T + 120 s.
    const t = setup({ now: T - HOUR, meta: synced })
    await t.loop.offline()
    await t.advance(60_000)
    t.write('typed')
    await t.advance(240_000)
    const phone = info({ id: 8, createdAt: T + 120_000, checksum: 'sum-phone', deviceId: 'dev-b', baseVersion: 5 })
    await t.loop.start({ ...stateOf(phone), history: [phone, own], skew: HOUR })
    // The page is in use, so it is not reloaded: the change goes to the history, below the phone's, and he is told.
    expect(t.uploads).toMatchObject([{ checksum: 'sum-typed', edited: true }])
    expect(t.sentAt).toEqual([T + 60_000])
    expect(t.notices).toEqual(['newer'])
  })

  it('emptied by the owner without a connection, it beats an older change of another device on the next load', async () => {
    const t = setup({ now: T, meta: synced })
    await t.loop.offline()
    await t.advance(60_000)
    t.write('')
    await t.advance(5_000)
    const phone = info({ id: 8, createdAt: T + 30_000, checksum: 'sum-phone', deviceId: 'dev-b', baseVersion: 5 })
    await t.loop.start({ ...stateOf(phone), history: [phone, own] })
    expect(t.uploads).toMatchObject([{ checksum: 'sum-', edited: true, reason: 'start' }])
    expect(t.sentAt).toEqual([T + 60_000])
    expect(t.staged).toEqual([])
  })

  it('a few words typed on a new phone without a connection never beat a full data set, now or later', async () => {
    const laptop = info({ id: 5, createdAt: T - 86_400_000, checksum: 'sum-full', deviceId: 'dev-b', baseVersion: 4 })
    const t = setup({ now: T, startedEmpty: true })
    await t.loop.offline()
    t.write('a few words')
    await t.advance(5_000)
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: laptop }))
    await t.loop.start(stateOf(laptop))
    expect(t.notices).toEqual(['newer'])
    t.write('a few more')
    await t.loop.flush('hidden')
    expect(t.uploads.map((u) => [u.checksum, u.edited, u.ids.baseVersion])).toEqual([
      ['sum-a few words', true, null],
      ['sum-a few more', true, null],
    ])
    expect(Math.max(...t.sentAt)).toBeLessThan(laptop.createdAt)
    // On the next visit the full data set is fetched; what was typed is in the history already.
    const next = setup({ now: T + 60_000, meta: t.meta })
    next.setContent('a few more')
    const kept = info({ id: 11, createdAt: t.sentAt.at(-1), checksum: 'sum-a few more' })
    await next.loop.start({ ...stateOf(laptop), history: [laptop, kept] })
    expect(next.steps).toEqual(['download', 'stage', 'reload'])
  })

  it('correcting the clock in one tab does not undo a later change made in another one', async () => {
    const sharedMeta = { ...newSyncMeta(), baseVersion: 5, baseCreatedAt: T - 9_000_000, changedAt: T - 5_000_000 }
    const one = setup({ now: T, sharedMeta })
    const two = setup({ now: T, sharedMeta })
    await one.loop.offline()
    await two.loop.offline()
    await one.advance(1_000)
    one.write('later edit in the first tab')
    await one.advance(PREPARE_DEBOUNCE_MS)
    expect(sharedMeta.changedAt).toBe(T + 1_000)
    two.neverUsed()
    const base = info({ id: 5, createdAt: T - 9_000_000, deviceId: sharedMeta.deviceId })
    await two.loop.start({ ...stateOf(base), skew: 60_000 })
    // Sent by the second tab, with the time of the change on the gate's clock, as far as its own clock has come.
    expect(two.uploads).toMatchObject([{ edited: true }])
    expect(two.sentAt).toEqual([T + 60_000])
    expect(sharedMeta).toMatchObject({ clockSkew: 60_000, changedAt: null })
  })

  it('a change that another tab has not sent yet is told to the gate by the tab that sends the data', async () => {
    const sharedMeta = { ...newSyncMeta(), ...synced }
    const t = setup({ now: T, sharedMeta })
    await t.loop.start(stateOf(own))
    // The other tab was killed after its edit; the app in this one saves the shared data.
    sharedMeta.changedAt = T + 10
    t.neverUsed()
    t.appWrite('shared data')
    await t.loop.flush('hidden')
    expect(t.uploads.map((u) => u.edited)).toEqual([false])
    expect(sharedMeta).toMatchObject({ changedAt: T + 10, lastPushed: null })
    t.setAnswer(stateOf({ id: 10, createdAt: T - 999, checksum: 'sum-shared data' }))
    await t.advance(MIN_PUSH_INTERVAL_MS)
    await t.loop.tick()
    expect(t.uploads.map((u) => u.edited)).toEqual([false, true])
    expect(t.sentAt.at(-1)).toBe(T + 10)
    expect(sharedMeta.changedAt).toBeNull()
  })

  it('a small wobble of the measured clock leaves the time of a sent change recognisable', async () => {
    const t = setup({ now: T, meta: { ...synced, changedAt: T - 500, clockSkew: 2_000 } })
    const delivered = info({ id: 6, createdAt: T - 500, checksum: 'sum-earlier', baseVersion: 5 })
    t.neverUsed()
    t.appWrite('rewritten at the start')
    await t.loop.start({ ...stateOf(delivered), history: [delivered, own], skew: 1_300 })
    expect(t.meta.clockSkew).toBe(2_000)
    // The change has arrived with that upload; what is sent now is the app's.
    expect(t.uploads).toMatchObject([{ edited: false, ids: { baseVersion: 6 } }])
    expect(t.sentAt).toEqual([T - 499])
  })

  it('the base itself was made the latest again: it comes back, and what the app rewrote goes to the history', async () => {
    const t = setup({ now: T, meta: synced })
    t.neverUsed()
    t.appWrite('rewritten')
    await t.loop.start(stateOf({ ...own, createdAt: T - 10 }))
    // Marked like a change by the owner: it may be the only copy, and must not be pruned before newer app writes.
    expect(t.uploads).toMatchObject([{ reason: 'archive', edited: true, ids: { baseVersion: null } }])
    expect(t.sentAt).toEqual([T - 11])
    expect(t.staged).toMatchObject([{ id: 5, createdAt: T - 10, conflict: false }])
    expect(t.notices).toEqual([])
  })

  it('a change made before the hub made its base the latest again loses to that copy, and is kept (D-70)', async () => {
    const t = await open()
    t.write('typed')
    const reused = { ...own, createdAt: T + 60_000 }
    // The gate stored it below the copy chosen again.
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: reused }))
    await t.loop.flush('hidden')
    expect(t.types()).toContain('needs-restore')
    expect(t.events).toContainEqual({ type: 'conflict', winner: 'remote' })
    expect(t.notices).toEqual(['newer'])
    expect(t.meta).toMatchObject({ baseVersion: 10, baseCreatedAt: T, changedAt: null })
  })

  it('a change made after the hub made its base the latest again replaces that copy', async () => {
    const t = await open()
    const reused = { ...own, createdAt: T + 30_000 }
    await t.advance(60_000)
    t.write('typed')
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: reused }))
    await t.loop.flush('hidden')
    expect(t.types()).not.toContain('needs-restore')
    expect(t.notices).toEqual(['kept'])
    expect(t.meta).toMatchObject({ baseVersion: 10, changedAt: null })
  })

  it('a later change made with the clock set back is not taken for the one sent at the floor above the base', async () => {
    // The clock was an hour behind, and was corrected while offline. The first change was sent while leaving, dated
    // above the base (the answer was lost); the second one, still before the correction, has an earlier time than that.
    const t = setup({ now: T, meta: { ...synced, changedAt: T - 3_000 } })
    t.neverUsed()
    t.setContent('second')
    const first = info({ id: 6, createdAt: T - 999, checksum: 'sum-first', baseVersion: 5 })
    await t.loop.start({ ...stateOf(first), history: [first, own] })
    expect(t.uploads).toMatchObject([{ checksum: 'sum-second', edited: true }])
    expect(t.sentAt).toEqual([T - 998])
  })

  it('a change sent while leaving, whose answer was lost, gives way to the base chosen again later (D-70)', async () => {
    const t = setup({ now: T, meta: { ...synced, changedAt: T - 600 } })
    t.neverUsed()
    t.setContent('typed')
    const sent = info({ id: 6, createdAt: T - 600, checksum: 'sum-typed', baseVersion: 5 })
    const reused = { ...own, createdAt: T - 100 }
    await t.loop.start({ ...stateOf(reused), history: [reused, sent] })
    // The change is in the history already: nothing to upload, the copy chosen in the hub comes back.
    expect(t.uploads).toEqual([])
    expect(t.staged).toMatchObject([{ id: 5, createdAt: T - 100 }])
  })

  it('two uploads sent while leaving from one base: the older one chosen again in the hub comes back', async () => {
    for (const changedAt of [T - 400, null]) {
      const t = setup({ now: T, meta: { ...synced, changedAt } })
      t.neverUsed()
      t.setContent('second')
      const first = info({ id: 6, createdAt: T - 500, checksum: 'sum-first', baseVersion: 5 })
      const second = info({ id: 7, createdAt: T - 400, checksum: 'sum-second', baseVersion: 5 })
      const reused = { ...first, createdAt: T - 100 }
      await t.loop.start({ ...stateOf(reused), history: [reused, second, own] })
      expect(t.uploads).toEqual([])
      expect(t.staged).toMatchObject([{ id: 6, createdAt: T - 100 }])
    }
  })

  it('its own older upload that the hub made the latest again is not taken for one of another tab', async () => {
    const t = setup({ now: T, meta: { ...synced, baseVersion: 5 } })
    await t.loop.start(stateOf(own))
    t.write('typed')
    // 6 was sent from here before this device fetched 5.
    const promoted = info({ id: 6, createdAt: T + 60_000, checksum: 'sum-old' })
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: promoted }))
    await t.loop.flush('hidden')
    expect(t.types()).toContain('needs-restore')
    expect(t.notices).toEqual(['newer'])
  })

  it('an older snapshot made the latest again while the page is open: the owner is told, nothing is sent', async () => {
    const t = await open()
    const promoted = info({ id: 2, createdAt: T + 5, checksum: 'sum-old', baseVersion: 1 })
    t.setAnswer({ ...stateOf(promoted), history: [promoted, own] })
    await t.loop.show()
    expect(t.notices).toEqual(['newer'])
    t.appWrite('autosave')
    await t.loop.flush('hidden')
    expect(t.uploads).toEqual([])
  })

  it('choosing the other version keeps the own change as one that lost', async () => {
    const phone = info({ id: 8, createdAt: T + 10, checksum: 'sum-phone', deviceId: 'dev-b', baseVersion: 5 })
    const t = await open()
    t.setAnswer({ ...stateOf(phone), history: [phone, own] })
    await t.loop.show()
    await t.advance(60_000)
    t.write('typed since')
    await t.loop.giveWay()
    expect(t.meta.changedAt).toBe(T + 9)
    const next = setup({ now: T + 70_000, meta: t.meta })
    next.setContent('typed since')
    await next.loop.start({ ...stateOf(phone), history: [phone, own] })
    expect(next.uploads).toMatchObject([{ reason: 'archive', checksum: 'sum-typed since', edited: true }])
    expect(next.staged[0]).toMatchObject({ id: 8, conflict: true })
  })
})

describe('a restore that came to nothing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const base = { lastPushed: { checksum: 'base', id: 5 }, baseVersion: 5, baseCreatedAt: 500 }
  const latest = info({ id: 7, createdAt: 700_000, checksum: 'sum-b', deviceId: 'dev-b', baseVersion: 5 })
  const state = { ...stateOf(latest), history: [latest, info({ id: 5, createdAt: 500, checksum: 'base' })] }

  it('is tried again, with what is known about the conflict, until it has failed often enough', async () => {
    for (let tries = 1; tries <= MAX_RESTORE_TRIES; tries++) {
      const t = setup({ meta: { ...base, restored: { ok: false, conflict: true, tries } } })
      t.neverUsed()
      await t.loop.start(state)
      expect(t.staged[0]).toEqual(
        tries < MAX_RESTORE_TRIES ? expect.objectContaining({ tries, conflict: true }) : undefined,
      )
      expect(t.notices).toEqual(tries < MAX_RESTORE_TRIES ? [] : ['failed'])
    }
  })

  it('what something changed unseen meanwhile is kept as the owner’s, also when the app writes at start-up', async () => {
    const t = setup({ meta: { ...base, restored: { ok: false, conflict: false, tries: 1 } } })
    t.neverUsed()
    t.appWrite('rewritten, with the unseen change in it')
    await t.loop.start(state)
    expect(t.uploads).toMatchObject([{ reason: 'archive', edited: true }])
    expect(t.staged[0]).toMatchObject({ conflict: true, tries: 1 })
  })

  it('never repeats for ever when the app deletes the metadata with every other database', async () => {
    const t = setup({ restoreTries: MAX_RESTORE_TRIES, startedEmpty: true })
    t.neverUsed()
    t.appWrite('seed')
    await t.loop.start(state)
    expect(t.steps).toEqual([])
    expect(t.notices).toEqual(['failed'])
    await t.loop.flush('hidden')
    expect(t.uploads).toEqual([])
  })

  it('what the app writes by itself while the restore is prepared is what the next page load compares with', async () => {
    const t = setup({ meta: base })
    t.neverUsed()
    vi.mocked(t.deps.download).mockImplementationOnce(async () => {
      t.appWrite('autosave')
      return [new Uint8Array([7])]
    })
    await t.loop.start(state)
    expect(t.staged[0]?.previous?.checksum).toBe('sum-autosave')
  })

  it('a change made in another tab while the restore is prepared goes to the history first', async () => {
    const sharedMeta = { ...newSyncMeta(), deviceId: 'dev-a', ...base }
    const t = setup({ sharedMeta })
    t.neverUsed()
    vi.mocked(t.deps.download).mockImplementationOnce(async () => {
      sharedMeta.changedAt = 650_000
      t.setContent('typed in the other tab')
      t.setLsChanged()
      return [new Uint8Array([7])]
    })
    await t.loop.start(state)
    expect(t.uploads.map((u) => [u.reason, u.checksum, u.edited])).toEqual([
      ['archive', 'sum-v0', true],
      ['archive', 'sum-typed in the other tab', true],
    ])
    expect(t.staged[0]).toMatchObject({ conflict: true, previous: { checksum: 'sum-typed in the other tab' } })
  })
})

describe('the hub has deleted every copy, because the page now excludes more', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const T = 1_800_000_000_000
  /** This device has v0, which was the newest when it was last sent. */
  const sent = {
    lastPushed: { checksum: 'sum-v0', id: 9 },
    baseVersion: 9,
    baseCreatedAt: T - 1_000,
  } satisfies Partial<SyncMeta>

  it('data that has not changed is sent again, as old as it is and marked as the only copy; then all is as before', async () => {
    const t = setup({ now: T, meta: sent })
    await t.loop.start(enabled)
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true, reason: 'start' }])
    expect(t.sentAt).toEqual([T - 999])
    expect(t.meta).toMatchObject({
      lastPushed: { checksum: 'sum-v0', id: 10 },
      baseVersion: 10,
      baseCreatedAt: T - 999,
    })
    // What the app writes from now on counts as such again.
    t.appWrite('v0-app')
    await t.advance(APP_PUSH_INTERVAL_MS)
    t.setAnswer(stateOf({ id: 10, createdAt: T - 999, checksum: 'sum-v0', baseVersion: 9 }))
    await t.loop.flush('hidden')
    expect(t.uploads[1]).toMatchObject({ checksum: 'sum-v0-app', edited: false })
    expect(t.notices).toEqual([])
  })

  it('goes above what a device with older data has sent meanwhile, without a notice', async () => {
    const older = { id: 12, createdAt: T - 50_000, checksum: 'sum-old', deviceId: 'dev-b', baseVersion: 4 }
    const t = setup({ now: T, meta: sent })
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: info(older) }))
    await t.loop.start(stateOf(older))
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true }])
    expect(t.sentAt).toEqual([T - 999])
    expect(t.notices).toEqual([])
    expect(t.staged).toEqual([])
  })

  it('the same data sent by a device that knew an older time gets the later one', async () => {
    const t = setup({ now: T, meta: sent })
    await t.loop.start(stateOf({ id: 12, createdAt: T - 50_000, checksum: 'sum-v0', deviceId: 'dev-b' }))
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true }])
    expect(t.sentAt).toEqual([T - 999])
  })

  it('an upload that fails is tried again on the next visit', async () => {
    const t = setup({ now: T, meta: sent })
    t.failUploads({ ok: false, status: 500, disable: false })
    await t.loop.start(enabled)
    const next = setup({ now: T, sharedMeta: t.meta })
    await next.loop.start(enabled)
    expect(next.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true }])
  })

  it('an upload that fails is tried again on the same visit too, as what it was', async () => {
    const older = { id: 12, createdAt: T - 50_000, checksum: 'sum-old', deviceId: 'dev-b', baseVersion: 4 }
    const words = { startedEmpty: true, lastPushed: { checksum: 'sum-v0', id: 9 } }
    const appData = { id: 12, createdAt: 1, checksum: 'sum-app', deviceId: 'dev-b' }
    for (const [meta, state, at] of [
      [sent, enabled, T - 999],
      [sent, stateOf(older), T - 999],
      [words, enabled, 1],
      [words, stateOf(appData), 2],
    ] as const) {
      const t = setup({ now: T, meta })
      t.failUploads({ ok: false, status: 500, disable: false })
      t.setAnswer(state)
      await t.loop.start(state)
      for (let i = 0; i < 2; i++) {
        await t.loop.flush('hidden')
        await t.loop.show()
      }
      t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: state.latest }))
      await t.loop.flush('hidden')
      expect(t.uploads.length).toBeGreaterThan(2)
      expect(t.uploads.every((snap) => snap.checksum === 'sum-v0' && snap.edited)).toBe(true)
      expect(new Set(t.sentAt)).toEqual(new Set([at]))
      expect(t.notices).toEqual([])
      expect(t.meta).toMatchObject({ lastPushed: { checksum: 'sum-v0' }, baseCreatedAt: at })
    }
  })

  it('a newer change that arrives before that upload succeeds is not beaten by it', async () => {
    const t = setup({ now: T, meta: sent })
    t.failUploads({ ok: false, status: 500, disable: false })
    await t.loop.start(enabled)
    const newer = { id: 13, createdAt: T + 1_000, checksum: 'sum-new', deviceId: 'dev-b', baseVersion: null }
    t.setAnswer(stateOf(newer))
    await t.loop.show()
    const before = t.uploads.length
    await t.loop.flush('hidden')
    expect(t.uploads).toHaveLength(before)
    expect(t.notices).toEqual(['newer'])
  })

  it('words that never could beat the others do not beat them now either: they are sent without a date', async () => {
    const t = setup({ now: T, meta: { startedEmpty: true, lastPushed: { checksum: 'sum-v0', id: 9 } } })
    await t.loop.start(enabled)
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true }])
    expect(t.sentAt).toEqual([1])
  })

  it('a change back to what was sent before is sent, when the gate does not have that any more', async () => {
    const other = { id: 12, createdAt: T - 500, checksum: 'sum-b', deviceId: 'dev-b', baseVersion: 11 }
    const t = setup({ now: T, meta: { ...sent, changedAt: T - 100 } })
    await t.loop.start(stateOf(other))
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true }])
    expect(t.sentAt).toEqual([T - 100])
  })

  it('a page load that is refused for its old list goes on recording: what the app creates stays the app’s', async () => {
    const t = setup({ now: T, startedEmpty: true })
    t.neverUsed()
    expect(await t.loop.disable(SYNC_EXCLUDE_CHANGED_STATUS)).toBe(true)
    t.appWrite('sample')
    await t.advance(PREPARE_DEBOUNCE_MS)
    expect(t.meta).toMatchObject({ fresh: true, startedEmpty: true, changedAt: null })
    t.write('typed')
    await t.advance(PREPARE_DEBOUNCE_MS)
    expect(t.meta).toMatchObject({ fresh: false, startedEmpty: true, changedAt: T + PREPARE_DEBOUNCE_MS })
    expect(t.uploads).toEqual([])
  })
})

describe('a page that the hub has reset', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const T = Date.UTC(2026, 11, 1)
  const before = { lastPushed: { checksum: 'sum-v0', id: 5 }, baseVersion: 5, baseCreatedAt: T - 1_000 }
  const reset = (latest: Partial<SyncSnapshotInfo> | null = null): SyncState => ({ ...stateOf(latest), reset: 5 })
  const CLEARED = { lastPushed: null, baseVersion: null, baseCreatedAt: 0, changedAt: null, reset: 0 }

  it('asks whose data this is, and sends and restores nothing without an answer, on this visit and the next', async () => {
    const others = info({ id: 9, createdAt: T, checksum: 'sum-customer-b', deviceId: 'dev-b' })
    for (const state of [reset(), reset(others)]) {
      const first = setup({ now: T, meta: before })
      await first.loop.start(state)
      first.write('still typing')
      await first.advance(APP_PUSH_INTERVAL_MS)
      await first.loop.tick()
      await first.loop.show()
      await first.loop.flush('hidden')
      const next = setup({ now: T, meta: first.meta })
      await next.loop.start(state)
      for (const t of [first, next]) {
        expect(t.notices).toEqual(['reset'])
        expect(t.steps).toEqual([])
        expect(t.meta).toMatchObject({ ...CLEARED, changedAt: t.meta.changedAt })
      }
    }
  })

  it('asks also when this device never synced the data it has, or the page is open', async () => {
    const unsynced = setup({ now: T })
    await unsynced.loop.start(reset())
    expect(unsynced.notices).toEqual(['reset'])

    const open = setup({ now: T, meta: before })
    await open.loop.start(stateOf({ id: 5, createdAt: T - 1_000, checksum: 'sum-v0' }))
    open.setAnswer(reset())
    await open.loop.show()
    expect(open.notices).toEqual(['reset'])
    open.write('typed')
    await open.loop.flush('hidden')
    expect(open.uploads).toEqual([])
  })

  it('asks about data that nobody can vouch for, after a restore was given up and the page opened without sync', async () => {
    // As the first data of a device it beats nothing, but it can be the earlier customer's.
    const meta = { fresh: true, startedEmpty: true }
    const t = setup({ now: T, meta: { ...meta, gaveUp: true } })
    await t.loop.start(reset())
    expect(t.notices).toEqual(['reset'])
    expect(t.uploads).toEqual([])
    const made = setup({ now: T, meta })
    await made.loop.start(reset())
    expect(made.notices).toEqual([])
    expect(made.sentAt).toEqual([1])
  })

  it('storage emptied before this device knew of the reset is nobody’s: the page keeps the data it has now', async () => {
    // The owner deleted the earlier customer's data here and, on another device, kept data for the page as it is now.
    const kept = info({ id: 9, createdAt: T + 30_000, checksum: 'sum-customer-b', deviceId: 'dev-b' })
    const t = setup({ now: T, meta: before })
    // The page has been open since before all of this: the deletion was made on it.
    t.setSinceOpen(65_000 + APP_PUSH_INTERVAL_MS)
    await t.loop.start(stateOf({ id: 5, createdAt: T - 1_000, checksum: 'sum-v0' }))
    await t.advance(60_000)
    t.write('')
    await t.advance(5_000)
    t.setAnswer({ ...reset(kept), history: [kept] })
    await t.advance(APP_PUSH_INTERVAL_MS)
    await t.loop.show()
    await t.loop.tick()
    await t.loop.flush('hidden')
    // Not asked: nothing of the earlier page is left. Told that the page has newer data.
    expect(t.notices).toEqual(['newer'])
    expect(t.uploads.filter((u) => u.edited)).toEqual([])
    expect(t.meta).toMatchObject({ reset: 5, changedAt: null })
  })

  it('a deletion made on an earlier visit, before this device knew of the reset, does not count for the page now', async () => {
    // The page starts empty because the owner deleted the earlier customer's data; the app creates its first data.
    const kept = info({ id: 9, createdAt: T - 500, checksum: 'sum-customer-b', deviceId: 'dev-b' })
    const t = setup({ now: T, meta: { changedAt: T - 100 }, startedEmpty: true })
    t.neverUsed()
    t.appWrite('seed')
    await t.loop.start({ ...reset(kept), history: [kept] })
    // What the app created is only kept in the history; the page gets the data it has now.
    expect(t.notices).toEqual([])
    expect(t.uploads).toMatchObject([{ checksum: 'sum-seed', reason: 'archive' }])
    expect(t.staged).toMatchObject([{ id: 9 }])
    expect(t.meta).toMatchObject({ reset: 5, changedAt: null })
  })

  it('does not ask when there is nothing from before: empty, made since, or the same as the page has now', async () => {
    const empty = setup({ now: T, meta: before })
    empty.setPrepare(async (gen) => ({
      gen,
      createdAt: 0,
      size: 1,
      checksum: 'sum-empty',
      chunks: [new Uint8Array(1)],
      chunkChecksums: [],
      empty: true,
    }))
    const seeded = setup({ now: T, startedEmpty: true })
    seeded.neverUsed()
    seeded.appWrite('seed')
    const same = setup({ now: T, meta: before })
    for (const t of [empty, seeded]) {
      await t.loop.start(reset())
      expect(t.notices).toEqual([])
      expect(t.sentAt).toEqual([1])
      expect(t.uploads[0]?.ids).toMatchObject({ baseVersion: null, reset: 5 })
      expect(t.meta.reset).toBe(5)
    }
    await same.loop.start(reset({ id: 9, createdAt: T, checksum: 'sum-v0', deviceId: 'dev-b' }))
    expect(same.notices).toEqual([])
    expect(same.uploads).toEqual([])
    expect(same.meta).toMatchObject({ reset: 5, baseVersion: 9 })
    // Settled: the next visit is like any other.
    const next = setup({ now: T, meta: same.meta })
    await next.loop.start(reset({ id: 9, createdAt: T, checksum: 'sum-v0', deviceId: 'dev-b' }))
    expect(next.types()).toContain('unchanged')
  })

  it('keeping the data makes it a change by the owner, made now: it wins over what the page has', async () => {
    const t = setup({ now: T, meta: before })
    const others = info({ id: 9, createdAt: T - 5, checksum: 'sum-sample', deviceId: 'dev-b' })
    await t.loop.start(reset(others))
    t.setAnswer(reset(others))
    t.setUploadResult(async (id) => ({ ok: true, id, duplicate: false, previous: others }))
    await t.advance(60_000)
    await t.loop.answerReset(true)
    expect(t.uploads).toMatchObject([{ checksum: 'sum-v0', edited: true, ids: { baseVersion: null, reset: 5 } }])
    expect(t.sentAt).toEqual([T + 60_000])
    expect(t.notices).toEqual(['reset', 'kept'])
    expect(t.meta).toMatchObject({ reset: 5, baseVersion: 10, changedAt: null })
  })

  it('asks also when all that is left from before is what the page’s list keeps on the device', async () => {
    const others = info({ id: 9, createdAt: T, checksum: 'sum-customer-b', deviceId: 'dev-b' })
    const settled = { reset: 5, changedAt: null }
    const setupLeft = () => {
      const t = setup({ now: T, meta: before, hasExcluded: true })
      t.setContent('')
      return t
    }
    const kept = setupLeft()
    await kept.loop.start(reset(others))
    expect(kept.notices).toEqual(['reset'])
    expect(kept.steps).toEqual([])
    kept.setAnswer(reset(others))
    await kept.loop.answerReset(true)
    // Nothing else is here, and that is no change by the owner: the page gets the data it has now.
    expect(kept.uploads).toEqual([])
    expect(kept.staged).toMatchObject([{ id: 9, conflict: false }])
    expect(kept.meta).toMatchObject(settled)

    const deleted = setupLeft()
    await deleted.loop.start(reset(others))
    await deleted.loop.answerReset(false)
    expect(deleted.staged).toMatchObject([{ reset: 5, next: { checksum: 'sum-nothing' } }])

    // The page has the same data now, and the rest can still be the earlier customer's.
    const same = setup({ now: T, meta: before, hasExcluded: true })
    const latest = reset({ id: 9, createdAt: T, checksum: 'sum-v0', deviceId: 'dev-b' })
    await same.loop.start(latest)
    expect(same.notices).toEqual(['reset'])
    same.setAnswer(latest)
    await same.loop.answerReset(true)
    expect(same.uploads).toEqual([])
    expect(same.meta).toMatchObject({ ...settled, baseVersion: 9 })

    // What cannot be looked at may be there.
    const unreadable = setupLeft()
    unreadable.deps.hasExcluded = async () => {
      throw new Error('blocked')
    }
    await unreadable.loop.start(reset(others))
    expect(unreadable.notices).toEqual(['reset'])
  })

  it('keeping it after the page was reset once more meanwhile does not ask again', async () => {
    const t = setup({ now: T, meta: before })
    await t.loop.start(reset())
    t.setAnswer({ ...reset(), reset: 6 })
    await t.loop.answerReset(true)
    expect(t.notices).toEqual(['reset'])
    expect(t.uploads).toMatchObject([{ edited: true, ids: { reset: 6 } }])
    expect(t.meta.reset).toBe(6)
  })

  it('asks about words typed offline on data that the app had created, once they are older than a few seconds', async () => {
    const t = setup({ now: T, startedEmpty: true })
    t.neverUsed()
    t.appWrite('seed')
    await t.loop.offline()
    await t.advance(60_000)
    t.setSinceOpen(60_000)
    t.write('a few words')
    await t.advance(PREPARE_DEBOUNCE_MS)
    expect(t.meta.fresh).toBe(false)
    await t.loop.start(reset())
    expect(t.notices).toEqual(['reset'])
    expect(t.uploads).toEqual([])
  })

  it('deleting it goes through a restore of nothing, with the data to compare with', async () => {
    const t = setup({ now: T, meta: before })
    await t.loop.start(reset())
    await t.loop.answerReset(false)
    expect(t.steps).toEqual(['stage', 'reload'])
    expect(t.staged[0]).toMatchObject({
      reset: 5,
      next: { checksum: 'sum-nothing' },
      previous: { checksum: 'sum-v0' },
    })
    // Data that cannot be read is not deleted either: the owner is asked again.
    const unreadable = setup({ now: T, meta: before })
    unreadable.setPrepare(async () => {
      throw new SyncCodecError('cannot encode a value of type Error')
    })
    await unreadable.loop.start(reset())
    await unreadable.loop.answerReset(false)
    expect(unreadable.deps.stageRestore).not.toHaveBeenCalled()
    expect(unreadable.notices).toEqual(['reset', 'reset'])
  })

  it('a second reset is noticed after the first was settled', async () => {
    const t = setup({ now: T, meta: { ...before, reset: 5 } })
    await t.loop.start({ ...enabled, reset: 5 })
    expect(t.notices).toEqual([])
    const again = setup({ now: T, meta: t.meta })
    await again.loop.start({ ...enabled, reset: 6 })
    expect(again.notices).toEqual(['reset'])
  })
})
