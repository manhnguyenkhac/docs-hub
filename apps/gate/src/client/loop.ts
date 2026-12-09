// Scheduling of sync.js: when to take a snapshot and when to push it (docs/ARCHITECTURE.md §4.6, D-45).
import type { SyncEventDetail, SyncPushReason } from '../sync-protocol'
import { PayloadTooLargeError } from './codec'
import type { SyncMeta } from './meta'
import type { PreparedSnapshot } from './payload'
import { canKeepalive, type SyncState, type UploadResult } from './transport'

/** Take a snapshot this long after the last recorded write. */
export const PREPARE_DEBOUNCE_MS = 2_000
/** While the page is visible, look for unrecorded changes and due pushes this often. */
export const RECONCILE_INTERVAL_MS = 10_000
/** While the page is visible, push at most once per this interval; hiding the page pushes at once. */
export const MIN_PUSH_INTERVAL_MS = 60_000
const MAX_PREPARE_ROUNDS = 3

export interface SyncLoopDeps {
  prepare(gen: number): Promise<PreparedSnapshot>
  upload(
    snap: PreparedSnapshot,
    ids: { deviceId: string; baseVersion: number | null },
    reason: SyncPushReason,
    keepalive: boolean,
  ): Promise<UploadResult>
  loadMeta(): Promise<SyncMeta>
  saveMeta(patch: Partial<SyncMeta>): Promise<void>
  /** True when localStorage differs from the last snapshot (catches writes that bypass the patched methods). */
  localStorageChanged(): boolean
  isVisible(): boolean
  now(): number
  emit(detail: SyncEventDetail): void
}

export interface SyncLoop {
  /** A write happened: the next snapshot is stale. */
  markDirty(): void
  start(state: SyncState): Promise<void>
  tick(): Promise<void>
  /** The page is being hidden or left: push now. Calls upload synchronously when a current snapshot is ready. */
  flush(reason: 'hidden' | 'pagehide'): Promise<void>
  stop(): void
}

export function createSyncLoop(deps: SyncLoopDeps): SyncLoop {
  let gen = 0
  let running = false
  let stopped = false
  let meta: SyncMeta | null = null
  let prepared: PreparedSnapshot | null = null
  let preparing: Promise<PreparedSnapshot> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let inflight: { checksum: string; promise: Promise<void> } | null = null
  let lastAttempt = Number.NEGATIVE_INFINITY
  /** Order of upload attempts, and the latest one whose success was recorded in meta. */
  let pushSeq = 0
  let appliedSeq = 0

  const emit = (detail: SyncEventDetail) => {
    try {
      deps.emit(detail)
    } catch {
      // Listeners must not break the loop.
    }
  }

  const reportError = (error: unknown, reason: SyncPushReason | null) => {
    if (error instanceof PayloadTooLargeError) emit({ type: 'too-large', size: error.size })
    else emit({ type: 'failed', reason, status: null, error: error instanceof Error ? error.message : String(error) })
  }

  const localStorageChanged = () => {
    try {
      return deps.localStorageChanged()
    } catch {
      return false
    }
  }

  const isCurrent = (snap: PreparedSnapshot | null): snap is PreparedSnapshot => snap !== null && snap.gen === gen

  function runPrepare(g: number): Promise<PreparedSnapshot> {
    const promise = deps.prepare(g).then((snap) => {
      prepared = snap
      emit({
        type: 'prepared',
        checksum: snap.checksum,
        size: snap.size,
        chunks: snap.chunks.length,
        changed: snap.checksum !== meta?.lastPushed?.checksum,
      })
      return snap
    })
    const clear = () => {
      if (preparing === promise) preparing = null
    }
    promise.then(clear, clear)
    return promise
  }

  /** Single-flight prepare; repeats while writes keep arriving, at most MAX_PREPARE_ROUNDS times. */
  async function ensurePrepared(reason: SyncPushReason | null): Promise<PreparedSnapshot | null> {
    for (let round = 0; round < MAX_PREPARE_ROUNDS; round++) {
      if (isCurrent(prepared)) return prepared
      preparing ??= runPrepare(gen)
      try {
        await preparing
      } catch (error) {
        reportError(error, reason)
        return null
      }
    }
    return prepared
  }

  function push(snap: PreparedSnapshot, reason: SyncPushReason, keepalive: boolean): Promise<void> {
    const current = meta
    if (!running || !current) return Promise.resolve()
    if (snap.checksum === current.lastPushed?.checksum) {
      emit({ type: 'unchanged', reason })
      return Promise.resolve()
    }
    if (inflight) {
      // The same snapshot is never sent twice.
      if (inflight.checksum === snap.checksum) return inflight.promise
      // A newer one waits for the upload in flight, except when the page is being hidden or left: then the
      // continuation might never run, so it is sent at once (the gate dedups by checksum).
      if (!keepalive) return inflight.promise.then(() => push(snap, reason, keepalive))
    }
    const seq = ++pushSeq
    lastAttempt = deps.now()
    let result: Promise<UploadResult>
    try {
      result = deps.upload(snap, { deviceId: current.deviceId, baseVersion: current.baseVersion }, reason, keepalive)
    } catch (error) {
      result = Promise.reject(error)
    }
    const entry = { checksum: snap.checksum, promise: Promise.resolve() }
    entry.promise = result
      .then(
        async (outcome) => {
          if (outcome.ok) {
            // An older upload that finishes after a newer one must not roll lastPushed back.
            if (seq > appliedSeq) {
              appliedSeq = seq
              current.lastPushed = { checksum: snap.checksum, id: outcome.id }
              current.baseVersion = outcome.id
              try {
                await deps.saveMeta({ lastPushed: current.lastPushed, baseVersion: outcome.id })
              } catch {
                // Kept in memory; the next open may push once more and the gate answers "duplicate".
              }
            }
            emit({
              type: 'pushed',
              reason,
              id: outcome.id,
              duplicate: outcome.duplicate,
              chunks: snap.chunks.length,
              keepalive: keepalive && canKeepalive(snap),
            })
          } else if (outcome.disable) {
            emit({ type: 'disabled', status: outcome.status })
            stop()
          } else {
            emit({ type: 'failed', reason, status: outcome.status === 0 ? null : outcome.status })
          }
        },
        (error: unknown) => reportError(error, reason),
      )
      .then(() => {
        if (inflight === entry) inflight = null
      })
    inflight = entry
    return entry.promise
  }

  function markDirty(): void {
    gen++
    if (!running) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void ensurePrepared(null)
    }, PREPARE_DEBOUNCE_MS)
  }

  async function start(state: SyncState): Promise<void> {
    if (running || stopped) return
    try {
      meta = await deps.loadMeta()
    } catch (error) {
      reportError(error, 'start')
      return
    }
    emit({ type: 'enabled', deviceId: meta.deviceId })
    const latest = state.latest
    if (latest && latest.deviceId !== meta.deviceId && latest.id !== meta.baseVersion) {
      // Another device pushed data this device has not seen. Until restore exists (T5.3), never overwrite it.
      emit({ type: 'needs-restore', latestId: latest.id })
      return
    }
    running = true
    const snap = await ensurePrepared('start')
    if (snap) await push(snap, 'start', false)
  }

  async function tick(): Promise<void> {
    if (!running || !deps.isVisible()) return
    if (localStorageChanged()) gen++
    // A pending debounce means writes are still arriving; let it prepare.
    if (!isCurrent(prepared) && timer === undefined) await ensurePrepared('interval')
    const snap = prepared
    if (!isCurrent(snap) || snap.checksum === meta?.lastPushed?.checksum) return
    if (deps.now() - lastAttempt < MIN_PUSH_INTERVAL_MS) return
    await push(snap, 'interval', false)
  }

  function flush(reason: 'hidden' | 'pagehide'): Promise<void> {
    if (!running) return Promise.resolve()
    if (localStorageChanged()) gen++
    if (isCurrent(prepared)) return push(prepared, reason, true)
    return ensurePrepared(reason).then((snap) => (snap && running ? push(snap, reason, true) : undefined))
  }

  function stop(): void {
    running = false
    stopped = true
    clearTimeout(timer)
    timer = undefined
  }

  return {
    markDirty,
    start: (state) => start(state).catch((error: unknown) => reportError(error, 'start')),
    tick: () => tick().catch((error: unknown) => reportError(error, 'interval')),
    flush: (reason) => flush(reason).catch((error: unknown) => reportError(error, reason)),
    stop,
  }
}
