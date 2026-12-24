// Scheduling of sync.js: when to take a snapshot, when to push it and when to restore one instead
// (docs/ARCHITECTURE.md §4.6, D-45).
import {
  SYNC_DISABLED_STATUSES,
  SYNC_EXCLUDE_CHANGED_STATUS,
  type SyncEventDetail,
  type SyncPushReason,
  type SyncSnapshotInfo,
} from '../sync-protocol'
import { PayloadTooLargeError, SyncCodecError } from './codec'
import { cannotBeat, decide, findUnconfirmed, isRewrite, isWiped } from './decide'
import { MAX_RESTORE_TRIES, type PendingRestore, type SyncMeta, UNKNOWN_DATA } from './meta'
import type { NoticeKind } from './notice'
import type { PreparedSnapshot } from './payload'
import { canKeepalive, type SyncState, type UploadIds, type UploadResult } from './transport'

/** Take a snapshot this long after the last recorded write. */
export const PREPARE_DEBOUNCE_MS = 2_000
/** While the page is visible, look for unrecorded changes and due pushes this often. */
export const RECONCILE_INTERVAL_MS = 10_000
/**
 * While the page is visible, wait this long between two pushes, or longer for a large snapshot: every chunk is a row
 * written to D1, whose free daily quota the gate needs to let the owner in. Hiding the page pushes at once, unless the
 * snapshot is large: then it has to wait as well, for the next visible moment or page load.
 */
export const MIN_PUSH_INTERVAL_MS = 60_000
export const PUSH_INTERVAL_PER_CHUNK_MS = 15_000
/** While the page is visible, what the app wrote by itself is not sent more often than this. */
export const APP_PUSH_INTERVAL_MS = 15 * 60_000
/** A write is the owner's change when he did something in the page at most this long before. */
export const OWNER_WRITE_MS = 10_000
/** Before a visible page uploads, it asks again what the gate has when it last heard so long ago. */
export const STATE_MAX_AGE_MS = 60_000
/**
 * A page counts as opening for this long, or until the gate answered. Until then its data may be replaced at any moment:
 * what the app or the user writes is kept in the history, but does not compete with a newer snapshot.
 */
export const OPENING_MS = 10_000
const MAX_PREPARE_ROUNDS = 3
/**
 * Below this the gate's clock is taken as before: two answers never measure quite the same, and the time of a change
 * that was already uploaded must stay recognisable.
 */
const CLOCK_DRIFT_MS = 1_000

export interface SyncLoopDeps {
  prepare(gen: number): Promise<PreparedSnapshot>
  fetchState(): Promise<{ status: number; state: SyncState | null }>
  upload(snap: PreparedSnapshot, ids: UploadIds, reason: SyncPushReason, keepalive: boolean): Promise<UploadResult>
  /** Resolves with the chunks once they match the checksum and can be written back by this browser. */
  download(snapshot: SyncSnapshotInfo): Promise<Uint8Array[]>
  loadMeta(): Promise<SyncMeta>
  updateMeta(change: (meta: SyncMeta) => Partial<SyncMeta>): Promise<void>
  /** Saves the decision to restore; nothing the app uses is changed yet. */
  stageRestore(restore: PendingRestore): Promise<void>
  cancelRestore(): Promise<void>
  /** Reloads the page to write the staged restore. Throws when that is impossible. */
  reloadToRestore(): void
  /** What replaces the data the owner does not want to keep. */
  prepareNothing(): Promise<PreparedSnapshot>
  /**
   * RestoreReport.tries of the restore that this tab has just reloaded for; 0 when there was none. Kept apart from the
   * metadata, which an app that deletes every database takes with it.
   */
  restoreTries: number
  /** The app had no data at all when this page started to load, also none that the page's list keeps on the device. */
  startedEmpty(): Promise<boolean>
  /** Something is here that only the page's list keeps on the device: no snapshot shows it. */
  hasExcluded(): Promise<boolean>
  /** Milliseconds since the owner last did something in this page; Infinity: nothing since it loaded. */
  sinceInput(): number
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
  /** The page is visible again: other devices may have pushed meanwhile. */
  show(): Promise<void>
  /** Before the owner reloads the page for the other device's version (notice `newer`). */
  giveWay(): Promise<void>
  /** The owner said whether to keep the data from before the page was reset (notice `reset`). */
  answerReset(keep: boolean): Promise<void>
  /**
   * Sync is not available in this session; `status`: what the gate answered. Resolves with whether the owner's changes
   * still have to be dated.
   */
  disable(status?: number): Promise<boolean>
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
  /** When the gate last said what it has. */
  let askedAt = Number.NEGATIVE_INFINITY
  let asking: Promise<boolean> | null = null
  /** It did not answer: not asked again before this time. */
  let askAgainAt = Number.NEGATIVE_INFINITY
  /** Writes made by the user in this page load, and whether some of them still need a change time. */
  let userWrites = 0
  let changedWhileOpening = false
  /** The gate has newer data than this page shows: only a change by the user may still be pushed. */
  let behind: SyncSnapshotInfo | null = null
  /** `createdAt` of the snapshot that the notice `newer` was last shown for. */
  let told = 0
  /** Id of what this device sent last, when the gate does not have it any more: the same data has to be sent again. */
  let goneId: number | null = null
  /**
   * The hub has deleted every copy (isWiped): this device's data goes there again above this time, that of the latest
   * snapshot now, and marked whoever made it, as the only copy. Null: nothing like that has happened.
   */
  let lostAbove: number | null = null
  /** The page was reset, and the owner has not said yet whose data this is: nothing is sent or restored. */
  let unanswered: SyncState | null = null
  let savedChange: number | null = null
  /** The gate has let the owner in, and he has nothing to answer about a reset: he can be told what cannot be copied. */
  let isAdmitted = false
  /** He knows it: once per page load is enough. */
  let isStuckTold = false

  /** Now on the gate's clock. */
  const now = () => deps.now() + (meta?.clockSkew ?? 0)
  const isOpening = () => undecided && deps.sinceOpen() < OPENING_MS
  /** The owner has done something here since the page loaded, so he may be in the middle of something. */
  const isUsed = () => deps.sinceInput() < Number.POSITIVE_INFINITY

  /**
   * When the owner last changed this data. Also when he emptied it: a browser that deletes the data deletes this time
   * with it, so empty storage without one is nobody's work.
   */
  const changeIn = (snap: PreparedSnapshot) => snap.changedAt ?? null
  /** What an upload is based on. `stronger`: the latest, which must stay it, also when it is that very base. */
  const idsOf = ({ deviceId, baseVersion, reset }: SyncMeta, stronger: SyncSnapshotInfo | null): UploadIds => ({
    deviceId,
    baseVersion: baseVersion === stronger?.id ? null : baseVersion,
    reset,
  })
  /** Nothing in it is lost when the page goes on from the latest snapshot. */
  const isCovered = (snap: PreparedSnapshot, latest: SyncSnapshotInfo | null) =>
    snap.empty === true || snap.checksum === latest?.checksum
  const isSent = ({ lastPushed }: SyncMeta, snap: PreparedSnapshot) =>
    lastPushed !== null && lastPushed.checksum === snap.checksum && lastPushed.id !== goneId
  /** From before the first sync: nobody knows what is in it and how old it is. */
  const isUndated = (current: SyncMeta, snap: PreparedSnapshot) =>
    current.baseVersion === null && !current.fresh && !snap.empty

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
    // Trying again does not help: without a word the owner would go on believing that there is a backup.
    const isLarge = error instanceof PayloadTooLargeError
    if (!isAdmitted || isStuckTold || !(isLarge || error instanceof SyncCodecError)) return
    isStuckTold = true
    deps.notify(isLarge ? 'large' : 'unsupported')
  }

  const isCurrent = (snap: PreparedSnapshot | null): snap is PreparedSnapshot => snap !== null && snap.gen === gen

  /** `unseenFor`: how long ago the write can have happened. */
  function recordWrite(unseenFor = 0): void {
    gen++
    // An app that rewrites its data while it starts, or on a timer nobody triggered, is not a change by the user.
    if (deps.sinceInput() > OWNER_WRITE_MS + unseenFor) return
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
      if (deps.localStorageChanged()) recordWrite(RECONCILE_INTERVAL_MS)
    } catch {
      // Blocked storage: the next snapshot reports it.
    }
  }

  function recordChange(current: SyncMeta): void {
    const first = current.changedAt === null
    // For good: the upload that clears `changedAt` does not make it the app's data again.
    current.fresh = false
    // The device's own time, even when it is before the base: a clock set back while offline is corrected by the next
    // answer of the gate (align). An upload always goes above its base all the same (push).
    current.changedAt = now()
    if (first) saveChange(current)
  }

  /** The exact time of the last change is saved with each snapshot; the first one at once, as "something is unsent". */
  function saveChange(current: SyncMeta): void {
    const at = current.changedAt
    if (at === null || at === savedChange) return
    savedChange = at
    const { clockSkew } = current
    deps
      // Another tab may have saved a later change, or corrected the clock since.
      .updateMeta((saved) => ({
        changedAt: Math.max(at + saved.clockSkew - clockSkew, saved.changedAt ?? 0),
        fresh: false,
      }))
      .catch(() => {
        // Without it the next page load still sees that the data differs, only not since when.
      })
  }

  function finishOpening(): void {
    undecided = false
    if (changedWhileOpening && meta) {
      recordChange(meta)
      saveChange(meta)
    }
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
    if (isSent(current, snap)) {
      if (current.changedAt !== null) void recordSent(current, snap.changedAt, {})
      emit({ type: 'unchanged', reason })
      return Promise.resolve()
    }
    const change = changeIn(snap)
    if (behind && change === null) return Promise.resolve()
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
    const isLost = lostAbove !== null
    const baseCreatedAt = Math.max(current.baseCreatedAt, lostAbove ?? 0)
    // See SyncUploadMeta.createdAt. Data from before the first sync has no known age: it counts as changed now.
    const undated = change === null && isUndated(current, snap)
    // Sent once before, it is as old as it was then.
    const time = Math.max(change ?? (undated && !isLost ? now() : 0), baseCreatedAt + 1)
    const stronger = behind && cannotBeat(current, behind) ? behind : null
    const createdAt = stronger ? Math.min(time, stronger.createdAt - 1) : time
    const ids = idsOf(current, stronger)
    const { deviceId, baseVersion } = ids
    const edited = change !== null || undated || isLost
    let result: Promise<UploadResult>
    try {
      result = deps.upload({ ...snap, createdAt, edited }, ids, reason, keepalive)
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
              lostAbove = null
              const other = outcome.previous
              // What another tab of this device sent since is in this snapshot too: both read the same storage. With a
              // later time than known here, the hub has made that upload, or the base, the latest again (D-70).
              const isKnown =
                other !== null &&
                ((other.id === baseVersion && other.createdAt <= baseCreatedAt) ||
                  (other.deviceId === deviceId && other.id > (baseVersion ?? 0) && other.createdAt <= createdAt))
              const unseen = isKnown ? null : other
              // The gate orders snapshots by createdAt; on a tie the later upload, this one, comes first.
              const newer = unseen && unseen.createdAt > createdAt ? unseen : null
              const lastPushed = { checksum: snap.checksum, id: outcome.id }
              // A device that cannot beat the latest goes on without a base: its next change cannot either.
              const isOutside = newer !== null && cannotBeat(current, newer)
              const base = isOutside ? {} : { baseVersion: outcome.id, baseCreatedAt: createdAt }
              await recordSent(current, snap.changedAt, { lastPushed, ...base })
              if (newer) fallBehind(newer)
              else behind = null
              // Nobody's change was replaced when either side only holds what the app rewrote by itself.
              if (unseen && change !== null && !isRewrite(baseCreatedAt, unseen.createdAt)) {
                emit({ type: 'conflict', winner: newer ? 'remote' : 'local' })
                if (!newer) deps.notify('kept')
              }
              if (newer && (change !== null || deps.isVisible())) tellNewer(newer)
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
            void disable(outcome.status)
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

  /** Remembers what the gate has, with the owner's changes up to `sentUntil`; a later one stays unsent. */
  async function recordSent(
    current: SyncMeta,
    sentUntil: number | null | undefined,
    sent: Partial<SyncMeta>,
  ): Promise<void> {
    const covered = sentUntil ?? 0
    Object.assign(current, sent)
    if (current.changedAt !== null && current.changedAt <= covered) current.changedAt = null
    const { clockSkew, changedAt: unsent } = current
    savedChange = unsent
    let others = 0
    try {
      await deps.updateMeta((saved) => {
        const shift = saved.clockSkew - clockSkew
        // A change the owner made in another tab of this device, which shares this data. Nobody has told the gate yet
        // that it is one, whether the snapshot holds it or not.
        others = (saved.changedAt ?? 0) - shift
        if (others <= Math.max(covered, unsent ?? 0)) others = 0
        if (others) return { ...sent, lastPushed: null }
        return { ...sent, changedAt: unsent === null ? null : unsent + shift }
      })
    } catch {
      // Kept in memory; the next open may push once more and the gate answers "duplicate".
    }
    if (others) {
      current.lastPushed = null
      current.changedAt = Math.max(current.changedAt ?? 0, others)
      gen++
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
    await deps.updateMeta(({ baseVersion, changedAt }) =>
      baseVersion === null ? { startedEmpty: true, fresh: changedAt === null } : {},
    )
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
    if (running || stopped || unanswered) return
    const late = !isOpening()
    meta ??= await loadMeta()
    const current = meta
    askedAt = deps.now()
    emit({ type: 'enabled', deviceId: current.deviceId })
    await align(current, state.skew)
    if (!(await settleReset(current, state))) return
    isAdmitted = true
    await catchUp(current, state)
    const { restored } = current
    const tries = Math.max(deps.restoreTries, restored ? (restored.tries ?? MAX_RESTORE_TRIES) : 0)
    // A restore that keeps coming to nothing, or whose result the app deletes, must not reload the page for ever.
    const isHeld = tries >= MAX_RESTORE_TRIES
    if (restored) {
      current.restored = null
      await deps.updateMeta(() => ({ restored: null }))
      const { ok, conflict } = restored
      emit({ type: 'restored', ok, conflict })
      if (isHeld && !ok) deps.notify('failed')
      else if (ok && conflict) deps.notify('replaced')
    }

    const { latest, history } = state
    const startedEmpty = await deps.startedEmpty()
    checkLocalStorage()
    // A restore was given up because something had changed the data unseen: that is not the app's doing, as far as
    // anybody knows.
    const isExplained = () => gen > 0 && !restored?.tries
    let chunks: Uint8Array[] | undefined
    let archived: string | undefined
    let staged = false
    const work = (snap: PreparedSnapshot | null) => {
      if (stopped) return Promise.resolve()
      finishOpening()
      if (isCurrent(prepared)) prepared.changedAt = current.changedAt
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
          if (latest && latest.id !== current.baseVersion) fallBehind(latest)
          return await work(null)
        }
        const disposable = startedEmpty && current.fresh && userWrites === 0 && !isUsed()
        const { checksum, empty } = snap
        const decision = decide(latest, history, current, {
          checksum,
          empty,
          disposable,
          wroteWhileOpening: isExplained(),
          changedWhileOpening,
        })
        if (!latest || decision.type === 'push') {
          await goOn(current, state, snap)
          return await work(snap)
        }
        // Not under the hands of an owner who has been working for a while.
        if (isHeld || (late && isUsed())) {
          fallBehind(latest)
          if (!isHeld) tellNewer(latest)
          else if (!restored) deps.notify('failed')
          return await work(snap)
        }

        chunks ??= await deps.download(latest)
        const edited = decision.conflict || (decision.archive && changedWhileOpening)
        if (decision.archive && archived !== snap.checksum) {
          const createdAt = Math.min(current.changedAt ?? latest.createdAt, latest.createdAt - 1)
          // Marked whoever made it: it is the only copy, and must outlive what apps save by themselves.
          const kept = { ...snap, createdAt, edited: true }
          const outcome = await deps.upload(kept, idsOf(current, latest), 'archive', false)
          if (!outcome.ok) {
            refusedUntil = deps.now() + (outcome.retryAfterMs ?? 0)
            throw new Error(`this device's data could not be kept in the history (${outcome.status})`)
          }
          archived = snap.checksum
        }
        if (userWroteSince(writes, snap)) continue
        // What the app has written by itself meanwhile is replaced too; the next page load compares with this.
        const before = disposable ? null : await ensurePrepared('start')
        if (!disposable && (!before || (before !== snap && (await changedElsewhere(current))))) continue
        // Before an earlier try came to nothing, this device's change was already kept in the history.
        const conflict = edited || restored?.conflict === true
        await deps.stageRestore({
          id: latest.id,
          createdAt: latest.createdAt,
          conflict,
          next: { checksum: latest.checksum, chunks },
          // An app that was interrupted while it created its first data must start from nothing again.
          previous: before && { checksum: before.checksum, chunks: before.chunks },
          tries,
        })
        staged = true
        if (userWroteSince(writes, before ?? snap)) {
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
      behind = latest
      deps.notify('failed')
      await work(null)
    }
  }

  function fallBehind(latest: SyncSnapshotInfo): void {
    if (behind?.createdAt !== latest.createdAt) emit({ type: 'needs-restore', latestId: latest.id })
    behind = latest
  }

  function tellNewer({ createdAt }: SyncSnapshotInfo): void {
    if (createdAt <= told) return
    told = createdAt
    deps.notify('newer')
  }

  const sentAs = ({ id, checksum, createdAt }: SyncSnapshotInfo): Partial<SyncMeta> => ({
    lastPushed: { checksum, id },
    baseVersion: id,
    baseCreatedAt: createdAt,
  })

  /** Goes on from this device's own upload when the latest snapshot contains it and the answer never arrived here. */
  async function catchUp(current: SyncMeta, { latest, history }: SyncState): Promise<void> {
    const own = findUnconfirmed(latest, history, current)
    // Dated at the floor above its base, it may hold an earlier change than one made here since with a clock set back.
    if (own) await recordSent(current, own.createdAt > current.baseCreatedAt + 1 ? own.createdAt : 0, sentAs(own))
  }

  /** The latest snapshot, if there is one, does not replace this device's data. */
  async function goOn(current: SyncMeta, { latest, history }: SyncState, snap: PreparedSnapshot): Promise<void> {
    const sent = current.lastPushed?.id ?? null
    goneId = history.some(({ id }) => id === sent) ? null : sent
    // `current` stays as it is until an upload succeeds: the next answer of the gate has to be read the same way.
    lostAbove = isWiped(latest, history, current) ? (latest?.createdAt ?? 0) : null
    if (latest && lostAbove === null) await adopt(current, latest, snap)
  }

  /** Goes on from the latest snapshot when it is the same data. */
  async function adopt(current: SyncMeta, latest: SyncSnapshotInfo, snap: PreparedSnapshot): Promise<void> {
    if (latest.checksum === snap.checksum) {
      const { lastPushed, changedAt } = current
      const sent = sentAs(latest)
      // The owner changed it later than the gate knows, and it ended in the same data: the next push says so.
      if (changedAt !== null && changedAt > latest.createdAt) sent.lastPushed = lastPushed
      await recordSent(current, latest.createdAt, sent)
    } else if (latest.id === current.baseVersion || isRewrite(current.baseCreatedAt, latest.createdAt)) {
      // No change by the owner is in it that this device does not have: what is sent from here goes above it, also when
      // this device's clock was behind. A base chosen again in the hub only gets here with a change made after that.
      current.baseCreatedAt = Math.max(current.baseCreatedAt, latest.createdAt)
      if (current.changedAt !== null) current.changedAt = Math.max(current.changedAt, latest.createdAt + 1)
      if (isCurrent(snap)) snap.changedAt = current.changedAt
    }
  }

  /** The page stays usable until it reloads: a change made meanwhile must reach the history as well. */
  function userWroteSince(writes: number, snap: PreparedSnapshot): boolean {
    checkLocalStorage()
    return userWrites !== writes || (isUsed() && !isCurrent(snap))
  }

  /** True when the owner has changed the data in another tab since this one last looked. */
  async function changedElsewhere(current: SyncMeta): Promise<boolean> {
    const known = current.changedAt ?? 0
    await align(current, current.clockSkew)
    return (current.changedAt ?? 0) > known
  }

  /**
   * Corrects the clock and takes over what another tab of this device has sent or changed: they share the app's data
   * and the metadata, so both are read and written in one transaction.
   */
  async function align(current: SyncMeta, measured: number): Promise<void> {
    const seq = appliedSeq
    let skew = measured
    let known: SyncMeta = current
    // An unsent change was timed before the clock was corrected; it cannot lie in the future.
    const correct = ({ changedAt, clockSkew }: SyncMeta) =>
      changedAt === null || clockSkew === skew ? changedAt : Math.min(changedAt + skew - clockSkew, deps.now() + skew)
    await deps.updateMeta((saved) => {
      if (Math.abs(measured - saved.clockSkew) < CLOCK_DRIFT_MS) skew = saved.clockSkew
      known = { ...saved, clockSkew: skew, changedAt: correct(saved) }
      return skew === saved.clockSkew ? {} : { clockSkew: skew, changedAt: known.changedAt }
    })
    const own = correct(current)
    current.clockSkew = skew
    current.changedAt = own
    // What this tab has sent in the meantime is newer than what was read.
    if (seq !== appliedSeq) return
    const hasMoved = known.baseVersion !== current.baseVersion || known.reset !== current.reset
    if (hasMoved) {
      const { lastPushed, baseVersion, baseCreatedAt, fresh, startedEmpty, reset } = known
      Object.assign(current, { lastPushed, baseVersion, baseCreatedAt, fresh, startedEmpty, reset })
    }
    const isLater = known.changedAt !== null && known.changedAt > (own ?? 0)
    if (isLater) current.changedAt = known.changedAt
    // Nobody here saw those writes: take a new snapshot.
    if (hasMoved || isLater) gen++
  }

  /**
   * The hub has deleted the page's snapshots since this device last synced, because the page was removed or belongs to
   * another customer now. What is here can be the earlier page's, so it is neither sent nor replaced before the owner
   * has said what it is. False: he is being asked.
   */
  async function settleReset(current: SyncMeta, state: SyncState): Promise<boolean> {
    const { reset, latest } = state
    if (reset <= current.reset) return true
    // Data made since this page began to open cannot be; without an answer for longer than that, nobody knows. Nor after
    // a restore that was given up: the page was used without sync, perhaps for long.
    const isNew = !current.gaveUp && (current.fresh || (deps.sinceOpen() < OPENING_MS && (await deps.startedEmpty())))
    const isFromBefore = current.baseVersion !== null || !isNew
    // A change made before this page opened, while the reset was not known here, was made to the earlier page: such as
    // the deletion that left the storage empty.
    const isOldChange = (current.changedAt ?? Number.POSITIVE_INFINITY) < now() - deps.sinceOpen()
    const settled: Partial<SyncMeta> = isFromBefore
      ? { ...UNKNOWN_DATA, reset }
      : { reset, ...(isOldChange && { changedAt: null }) }
    if (isFromBefore) {
      const snap = await ensurePrepared('start')
      const hasExcluded = await deps.hasExcluded().catch(() => true)
      if (stopped) return false
      if (!snap || hasExcluded || !isCovered(snap, latest)) {
        running = false
        unanswered = state
        delete settled.reset
      }
    }
    Object.assign(current, settled)
    // A snapshot prepared before still has the change time that is nobody's now.
    if ((isFromBefore || isOldChange) && prepared) prepared.changedAt = null
    await deps.updateMeta(() => settled)
    if (!unanswered) return true
    deps.notify('reset')
    return false
  }

  async function answerReset(keep: boolean): Promise<void> {
    const asked = unanswered
    const current = meta
    if (!asked || !current || stopped) return
    if (keep) {
      const answer = await deps.fetchState()
      const state = answer.state?.enabled ? answer.state : asked
      const snap = await ensurePrepared('start')
      // From now on it belongs to the page as it is, and is the newest there is. Unless the owner was only asked about
      // what stays on the device: a snapshot of nothing must not replace the page's data.
      const kept = { reset: state.reset, changedAt: snap && isCovered(snap, state.latest) ? null : now() }
      Object.assign(current, kept)
      await deps.updateMeta(() => kept)
      unanswered = null
      return start(state)
    }
    const { reset } = asked
    try {
      const snap = await ensurePrepared('start')
      if (!snap) throw new Error("this device's data cannot be read")
      const next = await deps.prepareNothing()
      await deps.stageRestore({ id: reset, createdAt: 0, conflict: false, next, previous: snap, reset })
      deps.reloadToRestore()
      stop()
    } catch (error) {
      await deps.cancelRestore().catch(() => {})
      deps.notify('reset')
      throw error
    }
  }

  /** Asks the gate what it has now. False: nothing can be pushed, because it did not answer or the owner is asked. */
  async function ask(current: SyncMeta): Promise<boolean> {
    await inflight?.promise
    const seq = pushSeq
    const { status, state } = await deps.fetchState()
    // An upload that began meanwhile is not in this answer; its own answer says whether this device is behind.
    const isOver = () => !running || seq !== pushSeq
    if (isOver()) return false
    if (!state?.enabled) {
      if (state || (SYNC_DISABLED_STATUSES as readonly number[]).includes(status)) {
        emit({ type: 'disabled', status })
        void disable(status)
      } else askAgainAt = deps.now() + STATE_MAX_AGE_MS
      return false
    }
    askedAt = deps.now()
    await align(current, state.skew)
    if (!(await settleReset(current, state))) return false
    await catchUp(current, state)
    const snap = await ensurePrepared('interval')
    const { latest, history } = state
    if (isOver() || !snap) return false
    const { checksum, empty } = snap
    const local = { checksum, empty, disposable: false, wroteWhileOpening: true }
    if (latest && decide(latest, history, current, local).type === 'restore') {
      fallBehind(latest)
      tellNewer(latest)
    } else {
      behind = null
      await goOn(current, state, snap)
    }
    return running
  }

  function askAgain(current: SyncMeta): Promise<boolean> {
    asking ??= ask(current).finally(() => {
      asking = null
    })
    return asking
  }

  /** The owner wants the other device's version, also in place of what he has changed here: that goes to the history. */
  async function giveWay(): Promise<void> {
    const at = behind?.createdAt
    if (at) await deps.updateMeta(({ changedAt }) => ((changedAt ?? 0) < at ? {} : { changedAt: at - 1 }))
  }

  async function show(): Promise<void> {
    if (running && meta && deps.isVisible()) await askAgain(meta)
  }

  const pauseFor = (snap: PreparedSnapshot) =>
    Math.max(MIN_PUSH_INTERVAL_MS, snap.chunks.length * PUSH_INTERVAL_PER_CHUNK_MS)
  const sinceAttempt = () => deps.now() - lastAttempt

  /** There is something a visible page may send now. */
  function isDue(current: SyncMeta, snap: PreparedSnapshot | null): snap is PreparedSnapshot {
    if (!isCurrent(snap) || isSent(current, snap)) return false
    const isOwners = changeIn(snap) !== null
    if (behind && !isOwners) return false
    return sinceAttempt() >= (isOwners ? pauseFor(snap) : Math.max(pauseFor(snap), APP_PUSH_INTERVAL_MS))
  }

  async function tick(): Promise<void> {
    const current = meta
    if (!running || !current || !deps.isVisible()) return
    checkLocalStorage()
    // A pending debounce means writes are still arriving; let it prepare.
    if (!isCurrent(prepared) && timer === undefined) await ensurePrepared('interval')
    if (!isDue(current, prepared)) return
    if (deps.now() - askedAt >= STATE_MAX_AGE_MS) {
      if (deps.now() < askAgainAt || !(await askAgain(current))) return
    }
    if (isDue(current, prepared)) await push(prepared, 'interval', false)
  }

  function flush(reason: 'hidden' | 'pagehide'): Promise<void> {
    if (!running) {
      if (meta) saveChange(meta)
      return Promise.resolve()
    }
    checkLocalStorage()
    // A large snapshot costs so many rows that hiding the page again and again would use up the day's.
    const send = (snap: PreparedSnapshot) =>
      pauseFor(snap) > MIN_PUSH_INTERVAL_MS && sinceAttempt() < pauseFor(snap)
        ? Promise.resolve()
        : push(snap, reason, true)
    if (isCurrent(prepared)) return send(prepared)
    return ensurePrepared(reason).then((snap) => (snap && running ? send(snap) : undefined))
  }

  function stop(): void {
    running = false
    stopped = true
    clearTimeout(timer)
    timer = undefined
  }

  /** Nothing is sent any more. What the owner changes is still dated, or the next visit would take it for the app's. */
  async function disable(status?: number): Promise<boolean> {
    running = false
    // Only the owner is told that the page goes by an old list. A new device then stays one: nothing goes unseen.
    const isOwner = status === SYNC_EXCLUDE_CHANGED_STATUS
    if (!isOwner) forgetFresh()
    try {
      meta ??= await loadMeta()
      // Before the first sync all data counts as changed anyway, and this can be a visitor's browser.
      if (meta.baseVersion === null && !isOwner) stop()
      else finishOpening()
    } catch {
      stop()
    }
    return !stopped
  }

  return {
    markDirty,
    offline: () => offline().catch((error: unknown) => reportError(error, null)),
    start: (state) => start(state).catch((error: unknown) => reportError(error, 'start')),
    tick: () => tick().catch((error: unknown) => reportError(error, 'interval')),
    flush: (reason) => flush(reason).catch((error: unknown) => reportError(error, reason)),
    show: () => show().catch((error: unknown) => reportError(error, null)),
    giveWay: () => giveWay().catch((error: unknown) => reportError(error, null)),
    answerReset: (keep) => answerReset(keep).catch((error: unknown) => reportError(error, null)),
    disable,
    stop,
  }
}
