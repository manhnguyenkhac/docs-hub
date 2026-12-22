// What to do when a page opens: push this device's data or restore the gate's (docs/ARCHITECTURE.md §4.6). Pure.
import type { SyncSnapshotInfo } from '../sync-protocol'
import type { SyncMeta } from './meta'

export interface LocalData {
  /** Checksum of what the device holds now. */
  checksum: string
  /** Everything here was written by the app itself while this page was opening: there is nothing to lose. */
  disposable: boolean
  /** The app wrote something while this page was opening, which can explain a difference nobody else recorded. */
  wroteWhileOpening: boolean
}

export type Decision =
  /** Push whatever differs; if another device changed the data too, this device's change is the newer one. */
  | { type: 'push' }
  /** `archive`: upload the local data first, it is nowhere else. `conflict`: tell the user. */
  | { type: 'restore'; archive: boolean; conflict: boolean }

/** Lower times only count uploads since an app created its first data: nobody has changed it (SyncUploadMeta.createdAt). */
const FIRST_CHANGE = 1e12

export function decide(
  latest: SyncSnapshotInfo | null,
  history: SyncSnapshotInfo[],
  meta: SyncMeta,
  local: LocalData,
): Decision {
  const { deviceId, baseVersion, changedAt } = meta
  // This device's own upload, sent while the page was left, so nobody here knows that it arrived. One that was made
  // from another base is different: another tab sent it while a restore was already replacing the data it came from.
  const own = latest?.deviceId === deviceId && (latest.baseVersion === baseVersion || changedAt !== null)
  // Nobody else pushed since this device did (or the other device has the very same data).
  if (!latest || own || latest.id === baseVersion || latest.checksum === local.checksum) return { type: 'push' }
  const isFirstData = local.disposable || meta.fresh
  // Data of unknown age from before the first sync still beats what an app created by itself on another device.
  if (baseVersion === null && !isFirstData && latest.createdAt < FIRST_CHANGE) return { type: 'push' }
  const saved = history.some((s) => s.checksum === local.checksum)
  // Uploads sent while leaving the page are never confirmed to it: look for the last change among this device's own.
  const delivered =
    changedAt === null ? undefined : history.find((s) => s.deviceId === deviceId && s.createdAt >= changedAt)
  const unsent = changedAt !== null && !delivered && !saved
  if (unsent && changedAt > latest.createdAt) return { type: 'push' }

  const archive = !saved && !local.disposable
  // Still what this device last sent or fetched: nobody changed it here, the history has only outgrown it.
  const untouched = local.checksum === meta.lastPushed?.checksum
  const unexplained = archive && !untouched && (baseVersion === null || !local.wroteWhileOpening)
  return {
    type: 'restore',
    archive,
    conflict: unsent || unexplained || wasSuperseded(delivered?.id ?? baseVersion, latest, history, deviceId),
  }
}

/** True when this device's change `id` reached the gate but `latest` was made without knowing it. */
function wasSuperseded(
  id: number | null,
  latest: SyncSnapshotInfo,
  history: SyncSnapshotInfo[],
  deviceId: string,
): boolean {
  const find = (wanted: number | null) => history.find((s) => s.id === wanted)
  const own = find(id)
  if (!own || own.deviceId !== deviceId) return false
  const base = find(own.baseVersion)
  // `createdAt` of the base + 1: only the app rewrote something, no change by the user was replaced.
  if (own.createdAt < FIRST_CHANGE || (base && own.createdAt <= base.createdAt + 1)) return false
  let at: SyncSnapshotInfo | undefined = latest
  while (at && at.id > own.id) {
    // Ids only grow from a base to what was built on it; anything else would loop for ever.
    const below: SyncSnapshotInfo | undefined = find(at.baseVersion)
    at = below && below.id < at.id ? below : undefined
  }
  return at !== own
}
