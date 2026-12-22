// Scheduling of sync.js: when to take a snapshot, when to push it and when to restore one instead
// (docs/ARCHITECTURE.md §4.6, D-45).
import type { SyncEventDetail, SyncPushReason, SyncSnapshotInfo } from '../sync-protocol'
import { PayloadTooLargeError } from './codec'
import { decide } from './decide'
import type { PendingRestore, SyncMeta } from './meta'
import type { NoticeKind } from './notice'
import type { PreparedSnapshot } from './payload'
import { canKeepalive, type SyncState, type UploadResult } from './transport'

/** Take a snapshot this long after the last recorded write. */
export const PREPARE_DEBOUNCE_MS = 2_000
/** While the page is visible, look for unrecorded changes and due pushes this often. */
export const RECONCILE_INTERVAL_MS = 10_000
/**
 * While the page is visible, wait this long between two pushes, or longer for a large snapshot: every chunk is a row
 * written to D1, whose free daily quota the gate needs to let the owner in. Hiding the page pushes at once.
 */
export const MIN_PUSH_INTERVAL_MS = 60_000
export const PUSH_INTERVAL_PER_CHUNK_MS = 15_000
/**
 * A page counts as opening for this long, or until the gate answered. Until then its data may be replaced at any moment:
 * what the app or the user writes is kept in the history, but does not compete with a newer snapshot.
 */
export const OPENING_MS = 10_000
const MAX_PREPARE_ROUNDS = 3
/** A clock that moved by less against the gate's is not worth a write to the metadata. */
const CLOCK_DRIFT_MS = 1_000

export interface SyncLoopDeps {
  prepare(gen: number): Promise<PreparedSnapshot>
  upload(
    snap: PreparedSnapshot,
    ids: { deviceId: string; baseVersion: number | null },
    reason: SyncPushReason,
    keepalive: boolean,
  ): Promise<UploadResult>
  /** Resolves with the chunks once they match the checksum and can be written back by this browser. */
  download(snapshot: SyncSnapshotInfo): Promise<Uint8Array[]>
  loadMeta(): Promise<SyncMeta>
  updateMeta(change: (meta: SyncMeta) => Partial<SyncMeta>): Promise<void>
  /** Saves the decision to restore; nothing the app uses is changed yet. */
  stageRestore(restore: PendingRestore): Promise<void>
  cancelRestore(): Promise<void>
  /** Reloads the page to write the staged restore. Throws when that is impossible. */
  reloadToRestore(): void
  /** The app had no data at all when this page started to load, and changes by the user can be told from the app's. */
  startedEmpty(): Promise<boolean>
  /** The user has tapped, clicked or typed in this page since it loaded. */
  userActive(): boolean
  /** Milliseconds since the page started to load. */
  sinceOpen(): number
  notify(kind: NoticeKind): void
  /** True when localStorage differs from the last snapshot (catches writes that bypass the patched methods). */
  localStorageChanged(): boolean
  isVisible(): boolean
  now(): number
  emit(detail: SyncEventDetail): void
}

export interface SyncLoop {
  /** A write happened: the next snapshot is stale. */
  markDirty(): void
  /** The gate cannot be reached yet: remember when the user changes something, to compare it later. */
  offline(): Promise<void>
  start(state: SyncState): Promise<void>
  tick(): Promise<void>
  /** The page is being hidden or left: push now. Calls upload synchronously when a current snapshot is ready. */
  flush(reason: 'hidden' | 'pagehide'): Promise<void>
  /** Sync is not available to this visitor. */
  disable(): void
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
  /** The gate answered 429: it takes nothing before this time. */
  let refusedUntil = Number.NEGATIVE_INFINITY
  /** Order of upload attempts, and the latest one whose success was recorded in meta. */
  let pushSeq = 0
  let appliedSeq = 0
  let undecided = true
  /** Writes made by the user in this page load, and whether some of them still need a change time. */
  let userWrites = 0
  let changedWhileOpening = false
  /** The gate has newer data than this page shows: only a change by the user may still be pushed. */
  let behind = false
  let savedChange: number | null = null

  /** Now on the gate's clock. */
  const now = () => deps.now() + (meta?.clockSkew ?? 0)
  const isOpening = () => undecided && deps.sinceOpen() < OPENING_MS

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

  const isCurrent = (snap: PreparedSnapshot | null): snap is PreparedSnapshot => snap !== null && snap.gen === gen

  function recordWrite(): void {
    gen++
    // An app that rewrites its data while it starts, or on a timer nobody triggered, is not a change by the user.
    if (!deps.userActive()) return
    userWrites++
    if (meta && !isOpening()) recordChange(meta)
    else {
      if (!changedWhileOpening) forgetFresh()
      changedWhileOpening = true
    }
  }

  /**
   * Catches writes that bypassed the patched methods. Only when nothing was recorded since the last snapshot: otherwise
   * the difference is already known, and an hour-old change would be taken for a new one.
   */
  function checkLocalStorage(): void {
    if (gen !== (prepared?.gen ?? 0)) return
    try {
      if (deps.localStorageChanged()) recordWrite()
    } catch {
      // Blocked storage: the next snapshot reports it.
    }
  }

  function recordChange(current: SyncMeta): void {
    const first = current.changedAt === null
    // Later than the data it is based on even when the clock is wrong, so the gate never takes it for an older state.
    current.changedAt = Math.max(now(), current.baseCreatedAt + 1)
    if (first) saveChange(current)
  }

  /** The exact time of the last change is saved with each snapshot; the first one at once, as "something is unsent". */
  function saveChange(current: SyncMeta): void {
    const at = current.changedAt
    if (at === null || at === savedChange) return
    savedChange = at
    deps
      .updateMeta((saved) => ({ changedAt: Math.max(at, saved.changedAt ?? 0) }))
      .catch(() => {
        // Without it the next page load still sees that the data differs, only not since when.
      })
  }

  function finishOpening(): void {
    undecided = false
    if (changedWhileOpening && meta) recordChange(meta)
    changedWhileOpening = false
  }

  function runPrepare(g: number): Promise<PreparedSnapshot> {
    const changedAt = meta?.changedAt ?? null
    if (meta) saveChange(meta)
    const promise = deps.prepare(g).then((taken) => {
      const snap = { ...taken, changedAt }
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
      if (current.changedAt !== null) void recordSent(current, snap, {})
      emit({ type: 'unchanged', reason })
      return Promise.resolve()
    }
    if (behind && !snap.changedAt) return Promise.resolve()
    // Still unsent: a later trigger or the next page load sends it.
    if (deps.now() < refusedUntil) return Promise.resolve()
    if (inflight) {
      // The same snapshot is never sent twice.
      if (inflight.checksum === snap.checksum) return inflight.promise
      // A newer one waits for the upload in flight, except when the page is being hidden or left: then the
      // continuation might never run, so it is sent at once (the gate dedups by checksum).
      if (!keepalive) return inflight.promise.then(() => push(snap, reason, keepalive))
    }
    const seq = ++pushSeq
    lastAttempt = deps.now()
    const { deviceId, baseVersion, baseCreatedAt } = current
    // See SyncUploadMeta.createdAt. Data from before the first sync has no known age: it counts as changed now.
    const unchanged = baseVersion === null && !current.fresh ? now() : 0
    const createdAt = Math.max(snap.changedAt ?? unchanged, baseCreatedAt + 1)
    let result: Promise<UploadResult>
    try {
      result = deps.upload({ ...snap, createdAt }, { deviceId, baseVersion }, reason, keepalive)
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
              await recordSent(current, snap, {
                lastPushed: { checksum: snap.checksum, id: outcome.id },
                baseVersion: outcome.id,
                baseCreatedAt: createdAt,
              })
              const other = outcome.previous
              const unseen = other && other.deviceId !== deviceId && other.id !== baseVersion ? other : null
              // The gate orders snapshots by createdAt; on a tie the later upload, this one, comes first.
              behind = unseen !== null && unseen.createdAt > createdAt
              // Nobody's change was replaced when either side only holds what the app rewrote by itself.
              if (unseen && snap.changedAt && unseen.createdAt > baseCreatedAt + 1) {
                emit({ type: 'conflict', winner: behind ? 'remote' : 'local' })
                deps.notify(behind ? 'newer' : 'kept')
              }
              if (unseen && behind) emit({ type: 'needs-restore', latestId: unseen.id })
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
            disable()
          } else {
            refusedUntil = deps.now() + (outcome.retryAfterMs ?? 0)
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

  /** Remembers what the gate has; a change made after the snapshot was taken stays unsent. */
  async function recordSent(current: SyncMeta, snap: PreparedSnapshot, sent: Partial<SyncMeta>): Promise<void> {
    const covered = snap.changedAt ?? 0
    Object.assign(current, sent)
    if (current.changedAt !== null && current.changedAt <= covered) current.changedAt = null
    const unsent = current.changedAt
    savedChange = unsent
    try {
      await deps.updateMeta(({ changedAt }) => ({
        ...sent,
        // Another tab may have recorded a later change.
        changedAt: unsent ?? (changedAt !== null && changedAt > covered ? changedAt : null),
      }))
    } catch {
      // Kept in memory; the next open may push once more and the gate answers "duplicate".
    }
  }

  function markDirty(): void {
    recordWrite()
    if (stopped) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      // Without the gate there is nothing to send yet, but the time of the last change must survive a crash.
      if (running) void ensurePrepared(null)
      else if (meta) saveChange(meta)
    }, PREPARE_DEBOUNCE_MS)
  }

  /** At once, because the first visit can end before the gate answers; the next one finds the app's data and no reason. */
  async function markFresh(): Promise<void> {
    if (!(await deps.startedEmpty())) return
    await deps.updateMeta(({ baseVersion, changedAt }) => ({ fresh: baseVersion === null && changedAt === null }))
  }
  const marked = markFresh().catch(() => {})

  function forgetFresh(): void {
    marked.then(() => deps.updateMeta(({ fresh }) => (fresh ? { fresh: false } : {}))).catch(() => {})
  }

  async function loadMeta(): Promise<SyncMeta> {
    await marked
    return deps.loadMeta()
  }

  async function offline(): Promise<void> {
    meta ??= await loadMeta()
    finishOpening()
  }

  async function start(state: SyncState): Promise<void> {
    if (running || stopped) return
    const late = !isOpening()
    meta ??= await loadMeta()
    const current = meta
    emit({ type: 'enabled', deviceId: current.deviceId })
    correctClock(current, state.skew)
    const { restored } = current
    if (restored) {
      current.restored = null
      await deps.updateMeta(() => ({ restored: null }))
      emit({ type: 'restored', ...restored })
      if (!restored.ok) deps.notify('failed')
      else if (restored.conflict) deps.notify('replaced')
    }

    const { latest, history } = state
    const startedEmpty = await deps.startedEmpty()
    checkLocalStorage()
    let chunks: Uint8Array[] | undefined
    let archived: string | undefined
    let staged = false
    const work = (snap: PreparedSnapshot | null) => {
      if (stopped) return Promise.resolve()
      finishOpening()
      if (snap && isCurrent(snap)) snap.changedAt = current.changedAt
      running = true
      return snap ? push(snap, 'start', false) : Promise.resolve()
    }
    try {
      for (let round = 0; round < MAX_PREPARE_ROUNDS; round++) {
        const writes = userWrites
        const snap = await ensurePrepared('start')
        if (stopped) return
        if (!snap) {
          // This device's data cannot be read, so it must neither be replaced nor take part in a conflict.
          if (latest && latest.id !== current.baseVersion && latest.deviceId !== current.deviceId) fallBehind(latest)
          return await work(null)
        }
        const disposable = startedEmpty && userWrites === 0
        const local = { checksum: snap.checksum, disposable, wroteWhileOpening: gen > 0 }
        const decision = decide(latest, history, current, local)
        if (!latest || decision.type === 'push') {
          if (latest && latest.checksum === snap.checksum) {
            await recordSent(current, { ...snap, changedAt: current.changedAt }, sentAs(latest))
          } else if (latest?.deviceId === current.deviceId) {
            // Sent while the page was being left, so the answer never arrived here.
            current.baseVersion = latest.id
            current.baseCreatedAt = Math.max(current.baseCreatedAt, latest.createdAt)
          }
          return await work(snap)
        }
        // One restore per visit, so the page can never reload in a loop; and not under the hands of a user who has been
        // working for a while.
        if (restored || (late && deps.userActive())) {
          fallBehind(latest)
          if (!restored) deps.notify('newer')
          return await work(snap)
        }

        chunks ??= await deps.download(latest)
        if (decision.archive && archived !== snap.checksum) {
          const createdAt = Math.min(current.changedAt ?? latest.createdAt, latest.createdAt - 1)
          const { deviceId, baseVersion } = current
          const outcome = await deps.upload({ ...snap, createdAt }, { deviceId, baseVersion }, 'archive', false)
          if (!outcome.ok) {
            refusedUntil = deps.now() + (outcome.retryAfterMs ?? 0)
            throw new Error(`this device's data could not be kept in the history (${outcome.status})`)
          }
          archived = snap.checksum
        }
        if (userWroteSince(writes)) continue
        const conflict = decision.conflict || (decision.archive && changedWhileOpening)
        await deps.stageRestore({
          id: latest.id,
          createdAt: latest.createdAt,
          conflict,
          next: { checksum: latest.checksum, chunks },
          // An app that was interrupted while it created its first data must start from nothing again.
          previous: disposable ? null : { checksum: snap.checksum, chunks: snap.chunks },
        })
        staged = true
        if (userWroteSince(writes)) {
          await deps.cancelRestore()
          staged = false
          continue
        }
        deps.reloadToRestore()
        emit({ type: 'restoring', id: latest.id, conflict })
        stop()
        return
      }
      throw new Error('the user keeps changing the data')
    } catch (error) {
      if (staged) await deps.cancelRestore().catch(() => {})
      if (stopped) return
      reportError(error, 'start')
      behind = true
      deps.notify('failed')
      await work(null)
    }
  }

  function fallBehind(latest: SyncSnapshotInfo): void {
    behind = true
    emit({ type: 'needs-restore', latestId: latest.id })
  }

  const sentAs = ({ id, checksum, createdAt }: SyncSnapshotInfo): Partial<SyncMeta> => ({
    lastPushed: { checksum, id },
    baseVersion: id,
    baseCreatedAt: createdAt,
  })

  /** The page stays usable until it reloads: a change made meanwhile must reach the history as well. */
  function userWroteSince(writes: number): boolean {
    checkLocalStorage()
    return userWrites !== writes
  }

  function correctClock(current: SyncMeta, skew: number): void {
    const drift = skew - current.clockSkew
    current.clockSkew = skew
    if (Math.abs(drift) < CLOCK_DRIFT_MS) return
    // An unsent change was timed before the clock was corrected; it cannot lie in the future.
    if (current.changedAt !== null) current.changedAt = Math.min(current.changedAt + drift, now())
    const { changedAt } = current
    deps.updateMeta(() => ({ clockSkew: skew, changedAt })).catch(() => {})
  }

  async function tick(): Promise<void> {
    if (!running || !deps.isVisible()) return
    checkLocalStorage()
    // A pending debounce means writes are still arriving; let it prepare.
    if (!isCurrent(prepared) && timer === undefined) await ensurePrepared('interval')
    const snap = prepared
    if (!isCurrent(snap) || snap.checksum === meta?.lastPushed?.checksum) return
    if (behind && !snap.changedAt) return
    const pause = Math.max(MIN_PUSH_INTERVAL_MS, snap.chunks.length * PUSH_INTERVAL_PER_CHUNK_MS)
    if (deps.now() - lastAttempt < pause) return
    await push(snap, 'interval', false)
  }

  function flush(reason: 'hidden' | 'pagehide'): Promise<void> {
    if (!running) {
      if (meta) saveChange(meta)
      return Promise.resolve()
    }
    checkLocalStorage()
    if (isCurrent(prepared)) return push(prepared, reason, true)
    return ensurePrepared(reason).then((snap) => (snap && running ? push(snap, reason, true) : undefined))
  }

  function stop(): void {
    running = false
    stopped = true
    clearTimeout(timer)
    timer = undefined
  }

  function disable(): void {
    stop()
    // From now on nobody sees what the user changes.
    forgetFresh()
  }

  return {
    markDirty,
    offline: () => offline().catch((error: unknown) => reportError(error, null)),
    start: (state) => start(state).catch((error: unknown) => reportError(error, 'start')),
    tick: () => tick().catch((error: unknown) => reportError(error, 'interval')),
    flush: (reason) => flush(reason).catch((error: unknown) => reportError(error, reason)),
    disable,
    stop,
  }
}
