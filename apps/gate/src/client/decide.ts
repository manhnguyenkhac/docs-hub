// What to do when a page opens, or later when the gate is asked again: push this device's data or restore the gate's
// (docs/ARCHITECTURE.md §4.6). Pure.
import type { SyncSnapshotInfo } from '../sync-protocol'
import type { SyncMeta } from './meta'

export interface LocalData {
  /** Checksum of what the device holds now. */
  checksum: string
  /** Everything here was written by the app itself while this page was opening: there is nothing to lose. */
  disposable: boolean
  /** No localStorage key and no record: the browser or the app has emptied the storage, or nothing was ever there. */
  empty?: boolean
  /** The app wrote something while this page was opening, which can explain a difference nobody else recorded. */
  wroteWhileOpening: boolean
  /** The owner changed something while this page was opening. Not timed yet: it does not compete with other changes. */
  changedWhileOpening?: boolean
}

export type Decision =
  /** Push whatever differs; if another device changed the data too, this device's change is the newer one. */
  | { type: 'push' }
  /** `archive`: upload the local data first, it is nowhere else. `conflict`: tell the user. */
  | { type: 'restore'; archive: boolean; conflict: boolean }

/**
 * Lower times only count uploads since an app created its first data: nobody has changed it (SyncUploadMeta.createdAt).
 * FIRST_EDIT_MS of packages/shared/src/backup.ts; not imported, so that the page script needs nothing of that package.
 */
const FIRST_CHANGE = 1e12

/**
 * Nobody changed the data between two snapshots with these times: what an app writes by itself counts up from the last
 * change in steps of 1 ms, and a person needs longer than this for the next change.
 */
export const isRewrite = (createdAt: number, later: number) => later - createdAt < 1_000

/**
 * A device that had no data and has never taken part in a data set that somebody changed holds a few words at most:
 * typed on a new phone without a connection, they must not take the place of everything else, however new they are.
 */
export function cannotBeat(meta: SyncMeta, latest: SyncSnapshotInfo): boolean {
  return meta.startedEmpty && meta.baseCreatedAt < FIRST_CHANGE && latest.createdAt >= FIRST_CHANGE
}

/**
 * This device's own upload, sent while a page was left, so nobody here knows that it arrived. It is newer than the base
 * and has the time this device gave it. One that is later than that was made the latest again in the hub, or another tab
 * sent it while a restore was already replacing the data it came from: it holds something this device does not have.
 */
function isUnconfirmed(snapshot: SyncSnapshotInfo, meta: SyncMeta): boolean {
  const { deviceId, baseVersion, baseCreatedAt, changedAt, lastPushed } = meta
  if (snapshot.deviceId !== deviceId || snapshot.id <= (baseVersion ?? 0)) return false
  // Sent before this device fetched its base, an older snapshot that the hub had given a later time.
  if (snapshot.createdAt <= baseCreatedAt) return false
  // Data from before the first sync got the time of its upload, which was not saved.
  if (baseVersion === null && changedAt === null) return lastPushed === null
  return snapshot.createdAt <= Math.max(changedAt ?? 0, baseCreatedAt + 1)
}

/** What a snapshot was made from, when it is still kept. Ids only grow from one to the next. */
const below = (history: SyncSnapshotInfo[], { id, baseVersion }: SyncSnapshotInfo) =>
  history.find((s) => s.id === baseVersion && s.id < id)

/** The unconfirmed upload of this device that the latest snapshot contains: it is the latest, or others went on from it. */
export function findUnconfirmed(
  latest: SyncSnapshotInfo | null,
  history: SyncSnapshotInfo[],
  meta: SyncMeta,
): SyncSnapshotInfo | undefined {
  let at = latest ?? undefined
  while (at && !isUnconfirmed(at, meta)) at = below(history, at)
  return at
}

/** What this device sent last could not beat the latest (cannotBeat), so its data is not what its base has become. */
const isOutside = ({ lastPushed, baseVersion }: SyncMeta) => lastPushed !== null && lastPushed.id !== baseVersion

/**
 * The hub has deleted the page's copies since this device last synced, because the page now excludes more: whatever is
 * there comes from a device with older data. The latest snapshot is never pruned, so nothing else looks like this: it
 * was at least as new as this device's base, and real data when this device could not beat it.
 */
export function isWiped(latest: SyncSnapshotInfo | null, history: SyncSnapshotInfo[], meta: SyncMeta): boolean {
  const { baseVersion, baseCreatedAt, lastPushed } = meta
  const sent = lastPushed?.id ?? baseVersion
  if (!latest) return lastPushed !== null
  const before = isOutside(meta) ? FIRST_CHANGE : baseCreatedAt
  return sent !== null && latest.createdAt < before && !history.some((s) => s.id === sent)
}

/** `meta` already counts the upload from findUnconfirmed as this device's base. */
export function decide(
  latest: SyncSnapshotInfo | null,
  history: SyncSnapshotInfo[],
  meta: SyncMeta,
  local: LocalData,
): Decision {
  const { deviceId, baseVersion, baseCreatedAt, changedAt, lastPushed } = meta
  // The hub has made the base the latest again since: as if the owner had changed it then (D-70).
  const isChosen = latest?.id === baseVersion && latest.createdAt > baseCreatedAt
  // Nobody else pushed since this device did (or the other device has the very same data).
  if (!latest || (latest.id === baseVersion && !isOutside(meta) && !isChosen) || latest.checksum === local.checksum)
    return { type: 'push' }
  const nothingToLose = local.disposable || (local.empty && changedAt === null)
  // Still what this device last sent or fetched: nobody changed it here.
  const untouched = local.checksum === lastPushed?.checksum
  if (isWiped(latest, history, meta) && (untouched || !nothingToLose)) return { type: 'push' }
  const isFirstData = local.disposable || local.empty || meta.fresh
  // Data of unknown age from before the first sync still beats what an app created by itself on another device.
  if (baseVersion === null && !isFirstData && latest.createdAt < FIRST_CHANGE) return { type: 'push' }
  const same = history.filter((s) => s.checksum === local.checksum)
  // Uploads sent while leaving the page are never confirmed to it: look for the last change among this device's own. A
  // later time than the change's means that the hub made an older upload the latest again.
  const delivered =
    changedAt === null ? undefined : history.find((s) => s.deviceId === deviceId && s.createdAt === changedAt)
  // Sent: the base itself, or sent from here since, or dated at the change or later (a change always comes after its
  // base, also with a clock set back). The same bytes from before the base, or from another device, are an earlier state
  // that the owner went back to: a change that nobody has yet.
  const changed = changedAt === null ? null : Math.max(changedAt, baseCreatedAt + 1)
  const isSent = same.some(
    (s) =>
      (baseVersion !== null && (s.id === baseVersion || (s.deviceId === deviceId && s.id > baseVersion))) ||
      (changed !== null && s.createdAt >= changed),
  )
  const unsent = changedAt !== null && !delivered && !isSent
  if (unsent && changedAt > latest.createdAt && !cannotBeat(meta, latest)) return { type: 'push' }
  // What the app wrote by itself on another device must not take the place of a change by the owner. Emptied storage
  // with a change time is the owner's work too: a browser that deletes it deletes that time as well.
  const isOwners = unsent || local.changedWhileOpening
  if (isOwners && baseVersion !== null && isRewrite(baseCreatedAt, latest.createdAt)) return { type: 'push' }

  // Also when the same bytes are in the history: that row may be the next one pruned.
  const archive = (unsent || same.length === 0) && !nothingToLose
  const unexplained = archive && !untouched && (baseVersion === null || !local.wroteWhileOpening)
  return {
    type: 'restore',
    archive,
    conflict: unsent || unexplained || wasSuperseded(delivered?.id ?? baseVersion, latest, history, meta),
  }
}

/** True when this device's change `id` reached the gate but `latest` was made without knowing it. */
function wasSuperseded(
  id: number | null,
  latest: SyncSnapshotInfo,
  history: SyncSnapshotInfo[],
  { deviceId, baseVersion }: SyncMeta,
): boolean {
  const own = history.find((s) => s.id === id)
  if (!own || own.deviceId !== deviceId) return false
  const base = below(history, own)
  // `createdAt` of the base + 1: only the app rewrote something, no change by the user was replaced.
  if (own.createdAt < FIRST_CHANGE || (base && own.createdAt <= base.createdAt + 1)) return false
  let at: SyncSnapshotInfo | undefined = latest
  while (at && at.id > own.id) at = below(history, at)
  if (at === own) return false
  // An older upload with a later time: the owner made it the latest again in the hub. Or this device's change was too
  // old when it arrived, and the answer already said so.
  return !(at && at.createdAt > own.createdAt && own.id === baseVersion)
}
