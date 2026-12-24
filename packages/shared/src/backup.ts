import type { CatalogVisibility } from './catalog.ts'

// Contract of the backup API (T5.4), for the owner's session or an API token of scope `backup:read`:
//   GET /api/backup                            → BackupResponse
//   GET /api/backup/snapshots/:id/chunks/:idx  → bytes, always an attachment of application/octet-stream
//     (404 snapshot_not_found: no such chunk, or the gate has pruned the snapshot since it was listed)
// A snapshot is the JSON a page's sync.js made of its localStorage and IndexedDB (docs/ARCHITECTURE.md §4.6). A chunk is
// one row of sync_chunks, as the gate stored it (at most SYNC_CHUNK_MAX_BYTES, characters whole): chunks 0 … `chunks`-1
// joined in order are that JSON in UTF-8. The Worker cannot hash a whole snapshot in one request: whoever joins the
// chunks checks `size` and `checksum`.

/**
 * kv_cache key of the snapshot the cron is copying to the backup repo: JSON with its id in `snapshotId`. The gate must
 * not prune that snapshot, or the copy of a large one starts over each time.
 */
export const BACKUP_PROGRESS_KEY = 'backup:progress'

/**
 * The earliest `created_at` (epoch ms) that is a date. A lower one, usually 1, marks data an app made by itself and
 * nobody has edited yet (SyncUploadMeta.createdAt in apps/gate/src/sync-protocol.ts).
 */
export const FIRST_EDIT_MS = 1e12
/** Stands where the date of such data would be. */
export const NEVER_EDITED = 'chưa ai sửa'

/** A completed snapshot; times are ISO 8601. */
export interface BackupSnapshot {
  id: number
  /** When its data was last edited; null when nobody has (FIRST_EDIT_MS). */
  createdAt: string | null
  /** UTF-8 bytes. */
  size: number
  /** SHA-256 of those bytes, in hex. */
  checksum: string
  deviceId: string
  chunks: number
  /** When this snapshot reached the backup repo; null while it waits. */
  backedUpAt: string | null
}

export interface BackupPage {
  slug: string
  title: string
  /** The latest one: completed, with the highest `createdAt` (apps/gate/src/sync-protocol.ts). */
  snapshot: BackupSnapshot
  /** The last time any snapshot of the page reached the backup repo. */
  lastBackupAt: string | null
}

/** How the pages were shared: no password, salt, token, hash or cred_version, so nothing here opens a page. */
export interface AccessBackup {
  pages: {
    slug: string
    visibility: CatalogVisibility
    hasPassword: boolean
    /** Links that were not revoked; they cannot be restored, only made again. */
    links: { label: string; expiresAt: string }[]
  }[]
}

export interface BackupResponse {
  /** Pages that have a snapshot, by slug. */
  pages: BackupPage[]
  access: AccessBackup
}

/** manifest.json next to the files of a snapshot, in the backup repo and in the downloaded zip. */
export interface SnapshotManifest {
  slug: string
  id: number
  /** ISO 8601, or NEVER_EDITED. */
  createdAt: string
  size: number
  checksum: string
  deviceId: string
  /** `v` of the payload; null when its start is not the one sync.js writes. */
  payloadVersion: number | null
  /** The files that joined in this order are the payload. */
  files: string[]
  /**
   * Customer of the page at that time, null for none: bringing the data back asks when it is another one now. Left out
   * when the page was not in the catalog, and in backups from before this field.
   */
  customer?: string | null
}

export function snapshotManifest(
  slug: string,
  snapshot: Pick<BackupSnapshot, 'id' | 'createdAt' | 'size' | 'checksum' | 'deviceId'>,
  payloadVersion: number | null,
  files: string[],
  customer?: string | null,
): SnapshotManifest {
  const { id, createdAt, size, checksum, deviceId } = snapshot
  const manifest = { slug, id, createdAt: createdAt ?? NEVER_EDITED, size, checksum, deviceId, payloadVersion, files }
  return customer === undefined ? manifest : { ...manifest, customer }
}

/** Reads `v` from the start of a payload, which is too large to parse here. */
export function payloadVersionOf(start: string): number | null {
  const version = /^\{"v":(\d{1,9}),/.exec(start)?.[1]
  return version === undefined ? null : Number(version)
}

/** A small JSON file of a backup: readable, and the same bytes for the same data. */
export const backupJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
