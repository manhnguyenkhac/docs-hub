import { z } from 'zod'
import { FIRST_EDIT_MS } from './backup.ts'

// Contract of the saved app data of one page (T5.3), behind the owner's session only (no API token):
//   GET  /api/pages/:slug/snapshots           → PageSnapshots
//   POST /api/pages/:slug/snapshots/:id/use   → PageSnapshots, with that copy as the current one
// Errors: 404 page_not_found; 404 snapshot_not_found (no such complete copy of this page, or the gate has pruned it).
// Using the copy that is current already changes nothing and answers 200: a repeated request must not look like a
// failure. The data itself comes from GET /api/backup/snapshots/:id/chunks/:idx (backup.ts), checked by the client.

export const PageSnapshotSchema = z.object({
  id: z.int().positive(),
  /** When the user last changed this data, or the owner chose to use it again: read it with `snapshotTime`. */
  createdAt: z.iso.datetime(),
  /** When the last piece of it reached the gate. */
  receivedAt: z.iso.datetime(),
  /** UTF-8 bytes. */
  size: z.int().nonnegative(),
  /** SHA-256 of those bytes, in hex. */
  checksum: z.string(),
  chunks: z.int().positive(),
  /** Start of the random id of the device it came from: enough to tell the owner's devices apart. */
  device: z.string(),
  /** The copy every device gets. */
  current: z.boolean(),
  /** This copy has reached the backup repo. Only the current one is ever sent there. */
  backedUp: z.boolean(),
})
export type PageSnapshot = z.infer<typeof PageSnapshotSchema>

export const PageSnapshotsSchema = z.object({
  /** Whether data sync is on for the page; without it devices neither send nor fetch data. */
  sync: z.boolean(),
  /** Sync is on, but the gate refuses it: page.json lacks these names of its `syncExclude` (PageMetaResponse). */
  missingExclusions: z.array(z.string()).optional(),
  /** Complete copies in the order that decides which one is current (apps/gate/src/sync-protocol.ts): it is first. */
  snapshots: z.array(PageSnapshotSchema),
})
export type PageSnapshots = z.infer<typeof PageSnapshotsSchema>

/** The clocks of the gate and the hub never differ by this much. */
const CLOCK_SKEW_MS = 60_000

/**
 * What the times of a copy say. `unedited`: nobody has changed this data. `reused`: the owner chose it again at `at`;
 * when it was edited is no longer known. The gate never stores a `createdAt` later than the upload, so a later one can
 * only come from the hub.
 */
export type SnapshotTime = { kind: 'unedited' } | { kind: 'edited' | 'reused'; at: string }

export function snapshotTime({ createdAt, receivedAt }: Pick<PageSnapshot, 'createdAt' | 'receivedAt'>): SnapshotTime {
  const created = Date.parse(createdAt)
  if (created < FIRST_EDIT_MS) return { kind: 'unedited' }
  return { kind: created > Date.parse(receivedAt) + CLOCK_SKEW_MS ? 'reused' : 'edited', at: createdAt }
}
