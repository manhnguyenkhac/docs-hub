import { z } from 'zod'
import { FIRST_EDIT_MS, type SnapshotManifest } from './backup.ts'

// Contract of the saved app data of one page (T5.3), behind the owner's session only (no API token):
//   GET  /api/pages/:slug/snapshots           → PageSnapshots
//   POST /api/pages/:slug/snapshots/:id/use   → PageSnapshots, with that copy as the current one
// Errors: 404 page_not_found; 404 snapshot_not_found (no such complete copy of this page, or the gate has pruned it).
// Using the copy that is current already changes nothing and answers 200: a repeated request must not look like a
// failure. The data itself comes from GET /api/backup/snapshots/:id/chunks/:idx (backup.ts), checked by the client.
//
// Bringing a copy back from a backup (issue #64), which the browser has unpacked, checked and rid of what the page
// never uploads:
//   GET  /api/pages/:slug/snapshots/import    → SnapshotImportRules
//   POST /api/pages/:slug/snapshots/import    → one chunk, as sync.js sends it to the gate: the header SYNC_META_HEADER
//     has SyncUploadMeta (apps/gate/src/sync-protocol.ts), of which the hub sets `deviceId`, `createdAt`,
//     `edited` and `reason`.
//     202 { received } while chunks are missing, 200 { received } once the copy is the current one; the list has to be
//     read again (10 ms of CPU per request). A chunk or a whole upload can be sent again. Until the last chunk the page's data stays as it was.
// Errors of both: 404 page_not_found; 409 sync_off, page_gone (devices could not get the copy) and exclusions_unknown (the
// hub has no note of what the page never uploads, so the gate does not sync it either). Of POST, as the gate's: 400
// bad_meta, bad_chunk, other_upload, size_mismatch; 409 unknown_upload, out_of_order, other_chunk, page_reset; 412
// exclude_changed; 413 too_large; 429 daily_limit with Retry-After; 503 busy; 507 no_space.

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
  /** The names in force on `syncExclude`, with the missing ones; absent when there are none. */
  exclusions: z.array(z.string()).optional(),
  /** Complete copies in the order that decides which one is current (apps/gate/src/sync-protocol.ts): it is first. */
  snapshots: z.array(PageSnapshotSchema),
})
export type PageSnapshots = z.infer<typeof PageSnapshotsSchema>

/** What the browser needs to know before it reads a backup. */
export const SnapshotImportRulesSchema = z.object({
  /** excludedNames() of what the page never uploads: a backup from before a name was added still holds what it means. */
  excluded: z.array(z.string()),
  /** The page's reset marker: a snapshot up to this id is from before the page was removed or given away. */
  reset: z.int().nonnegative(),
  customer: z.string().nullable(),
})
export type SnapshotImportRules = z.infer<typeof SnapshotImportRulesSchema>

/** manifest.json of a backup, which anybody can have changed. */
export const SnapshotManifestSchema: z.ZodType<SnapshotManifest> = z.object({
  slug: z.string(),
  id: z.int(),
  createdAt: z.string(),
  size: z.int().positive(),
  checksum: z.string(),
  deviceId: z.string(),
  payloadVersion: z.int().nullable(),
  files: z.array(z.string()).min(1),
  customer: z.string().nullable().optional(),
})

/** Stands where the id of the device would be in a copy that came from a backup. No browser has it. */
export const IMPORT_DEVICE_ID = '00000000-0000-4000-8000-000000000000'
/** Whether a copy came from a backup; `device` as in PageSnapshot, or the whole id. */
export const isImported = (device: string) => device.length >= 8 && IMPORT_DEVICE_ID.startsWith(device)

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
