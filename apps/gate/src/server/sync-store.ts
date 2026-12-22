// Where the data sync keeps snapshots (docs/ARCHITECTURE.md §4.6, T5.2): every D1 statement of it and its limits.
// Snapshots share the database with the grants and the attempt counters of the gate, and a full database would lock
// the owner out of every page, and so would a day without writes left. So both are bounded, by declared sizes and
// chunk counts that no upload can exceed.
import { BACKUP_PROGRESS_KEY } from '@docs-hub/shared/backup'
import { SYNC_RESET_PREFIX } from '@docs-hub/shared/gate'
import { SYNC_EXCLUDE_PREFIX } from '@docs-hub/shared/sync-exclude'
import {
  SYNC_KEEP_SNAPSHOTS,
  SYNC_KEEP_UNEDITED,
  type SyncSnapshotInfo,
  type SyncUploadMeta,
} from '../sync-protocol.ts'

/** Snapshots of one page, unfinished uploads included. Above it the page's oldest ones make room. */
export const PAGE_BUDGET_BYTES = 60_000_000
/** Snapshots of all pages (D1 Free: 500 MB per database). Above it uploads are refused; nothing is deleted for them. */
export const TOTAL_BUDGET_BYTES = 300_000_000
/** An upload without its last chunk after this long is given up. */
export const ABANDONED_AFTER_MS = 60 * 60 * 1000
/** Uploads of one page that run at the same time; the oldest gives way to one more. */
export const MAX_UNFINISHED = 10

/**
 * Chunks stored per UTC day for all pages together. D1 Free has 100,000 row writes a day. An upload of n chunks costs up
 * to 10 + 4n of them: 7 for its row with the index entries, 3 when that row is deleted later (pruned, over the budget or
 * given up), and 4 per chunk, half of them for its deletion. One-chunk uploads are the most expensive per chunk, so this
 * many chunks cost at most 40,600. What else shares the writes is in access-log.ts.
 */
export const MAX_CHUNKS_PER_DAY = 2_900
/** The last chunks of a day are for small uploads only, so that one large app cannot keep the others from saving. */
export const RESERVED_CHUNKS = 290
export const SMALL_UPLOAD_CHUNKS = 4
const DAY_MS = 24 * 60 * 60 * 1000

/** One row of `sync_snapshots`: a snapshot, or an upload that has not finished. */
export interface SnapshotRow extends SyncSnapshotInfo {
  upload: string
  /** When the first chunk arrived, on the gate's clock. */
  receivedAt: number
  completedAt: number | null
  /** 1 for the snapshot that the hub is copying to the backup repo. */
  inBackup: 0 | 1
  /** 1 when it holds a change the owner made (SyncUploadMeta.edited). */
  edited: 0 | 1
}

/** Which of two snapshots goes first when the page is over its budget: what the app wrote, then the older upload. */
export const keptLonger = (a: SnapshotRow, b: SnapshotRow) => b.edited - a.edited || b.id - a.id

/**
 * The order in which SYNC_KEEP_SNAPSHOTS are kept, like the pruning after an upload: the newest few without a change by
 * the owner, then those with one, then the newer upload.
 */
export function inKeepOrder(rows: SnapshotRow[]): SnapshotRow[] {
  const newestFirst = [...rows].sort((a, b) => b.id - a.id)
  const reserved = newestFirst.filter((row) => !row.edited).slice(0, SYNC_KEEP_UNEDITED)
  const rank = (row: SnapshotRow) => (reserved.includes(row) ? 2 : row.edited)
  return newestFirst.sort((a, b) => rank(b) - rank(a) || b.id - a.id)
}

export interface PageSnapshots {
  /** Complete snapshots in the protocol's order: the first one is the latest. */
  complete: SnapshotRow[]
  unfinished: SnapshotRow[]
  /** The page's reset marker (SyncStateResponse.reset). */
  reset: number
  /** Fingerprint of what the page never uploads, as the hub knows it (SyncUploadMeta.exclude); empty without a list. */
  exclude: string
  /** Declared bytes of all pages together. */
  totalBytes: number
  /** Chunks of all uploads of all pages that began today (UTC). */
  chunksToday: number
}

/**
 * Id of the snapshot that the hub is copying to the backup repo; NULL when there is none. The copy takes many cron runs
 * (T5.4) and starts over when its snapshot is gone, so on a page in constant use it would never end: this one is never
 * deleted. A row that is not JSON counts as none: it must not stop the sync of every page.
 */
const IN_BACKUP = `(SELECT CASE WHEN json_valid(value) THEN value ->> '$.snapshotId' END
  FROM kv_cache WHERE key = '${BACKUP_PROGRESS_KEY}')`
const COLUMNS = `id, upload_id AS upload, device_id AS deviceId, base_version AS baseVersion, size, checksum,
  chunk_count AS chunks, created_at AS createdAt, received_at AS receivedAt, completed_at AS completedAt,
  id IS ${IN_BACKUP} AS inBackup, edited`
/** The page's reset marker; `slug` is the parameter with the slug. */
const resetOf = (slug: string) =>
  `COALESCE((SELECT CAST(value AS INTEGER) FROM kv_cache WHERE key = '${SYNC_RESET_PREFIX}' || ${slug}), 0)`
/**
 * PageSnapshots.exclude. '?' equals no fingerprint, so the page does not sync: the hub has written no row that can be
 * read. It writes one for every page that syncs, and a lost one again in the next run that compares the pages: when
 * `main` has moved, or when the pointer to HEAD is gone with the row, as in an emptied kv_cache.
 */
const excludeOf = (slug: string) =>
  `COALESCE((SELECT CASE WHEN json_valid(value) THEN value ->> '$.fingerprint' END
    FROM kv_cache WHERE key = '${SYNC_EXCLUDE_PREFIX}' || ${slug}), '?')`
/** The day's counter; `day` is the parameter with the start of the UTC day. Yesterday's window counts as 0. */
const chunksToday = (day: string) =>
  `COALESCE((SELECT count FROM rate_limits WHERE key = 'sync:day' AND window_start >= ${day}), 0)`
const TOTALS = `SELECT COALESCE(SUM(size), 0) AS totalBytes, ${chunksToday('?1')} AS chunksToday FROM sync_snapshots`
const LATEST_FIRST = 'ORDER BY created_at DESC, id DESC'

export function infoOf(row: SnapshotRow): SyncSnapshotInfo {
  const { id, createdAt, checksum, size, chunks, deviceId, baseVersion } = row
  return { id, createdAt, checksum, size, chunks, deviceId, baseVersion }
}

/**
 * What is stored for the page; null when sync is off for it (`pages.sync`) or the hub does not know it. The totals only
 * with `now`, for an upload: they read a row of every snapshot of all pages, and the daily row reads are shared too.
 */
export async function readSnapshots(
  db: D1Database,
  slug: string,
): Promise<Pick<PageSnapshots, 'complete' | 'unfinished' | 'reset' | 'exclude'> | null>
export async function readSnapshots(db: D1Database, slug: string, now: number): Promise<PageSnapshots | null>
export async function readSnapshots(db: D1Database, slug: string, now?: number) {
  const [page, rows, totals] = await db.batch([
    db
      .prepare(
        `SELECT ${resetOf('slug')} AS reset, ${excludeOf('slug')} AS exclude FROM pages WHERE slug = ?1 AND sync = 1`,
      )
      .bind(slug),
    db.prepare(`SELECT ${COLUMNS} FROM sync_snapshots WHERE slug = ?1 ${LATEST_FIRST}`).bind(slug),
    ...(now === undefined ? [] : [db.prepare(TOTALS).bind(startOfDay(now))]),
  ])
  const known = page?.results[0] as Pick<PageSnapshots, 'reset' | 'exclude'> | undefined
  if (!known) return null
  const all = (rows?.results ?? []) as SnapshotRow[]
  return {
    ...known,
    complete: all.filter((row) => row.completedAt !== null),
    unfinished: all.filter((row) => row.completedAt === null),
    ...(totals?.results[0] as Pick<PageSnapshots, 'totalBytes' | 'chunksToday'> | undefined),
  }
}

/** A chunk of a complete snapshot of this page. One statement: a snapshot being pruned is there or is not. */
export async function readChunk(db: D1Database, slug: string, id: number, idx: number): Promise<string | null> {
  return db
    .prepare(
      `SELECT c.data FROM sync_chunks c
       JOIN sync_snapshots s ON s.id = c.snapshot_id AND s.completed_at IS NOT NULL
       JOIN pages p ON p.slug = s.slug AND p.sync = 1
       WHERE s.slug = ?1 AND s.id = ?2 AND c.idx = ?3`,
    )
    .bind(slug, id, idx)
    .first<string>('data')
}

const startOfDay = (now: number) => now - (now % DAY_MS)
/** How far the day's counter may go with an upload of `count` chunks. */
const dayLimit = (count: number) => MAX_CHUNKS_PER_DAY - (count > SMALL_UPLOAD_CHUNKS ? RESERVED_CHUNKS : 0)

/** Null when a new upload of `count` chunks may begin today, else the seconds until tomorrow (UTC, as D1 counts). */
export function secondsToWait(page: PageSnapshots, count: number, now: number): number | null {
  if (page.chunksToday + count <= dayLimit(count)) return null
  return Math.ceil((startOfDay(now) + DAY_MS - now) / 1000)
}

/** Ids to delete for a new upload. One that was completed, or is being backed up, in the meantime is spared. */
export interface Removal {
  unfinished: number[]
  complete: number[]
}

/**
 * What to delete so that a new upload of `size` bytes fits; null when it cannot fit. Abandoned uploads go in any case.
 * When the page is still over a limit, its unfinished uploads go first, oldest first: their data is still on the
 * device, which sends it again. Then the oldest snapshots, those without a change by the owner first, never the latest
 * one or the one being backed up. Only the page's own limits delete anything; with the new one, three payloads of the
 * largest size just fit into them.
 */
export function makeRoom(page: PageSnapshots, size: number, now: number): Removal | null {
  const removal: Removal = { unfinished: [], complete: [] }
  let freed = 0
  const remove = (list: 'unfinished' | 'complete', row: SnapshotRow) => {
    removal[list].push(row.id)
    freed += row.size
  }
  const pageBytes = [...page.complete, ...page.unfinished].reduce((sum, row) => sum + row.size, size)
  const isOver = () => pageBytes - freed > PAGE_BUDGET_BYTES
  const oldestFirst = (a: SnapshotRow, b: SnapshotRow) => a.id - b.id

  const running = page.unfinished.filter((row) => row.receivedAt >= now - ABANDONED_AFTER_MS)
  for (const row of page.unfinished) if (!running.includes(row)) remove('unfinished', row)
  running.sort(oldestFirst).forEach((row, index) => {
    if (isOver() || running.length - index >= MAX_UNFINISHED) remove('unfinished', row)
  })
  const older = page.complete.slice(1).filter((row) => !row.inBackup)
  for (const row of older.sort(keptLonger).reverse()) if (isOver()) remove('complete', row)
  return !isOver() && page.totalBytes - freed + size <= TOTAL_BUDGET_BYTES ? removal : null
}

export interface Chunk {
  meta: SyncUploadMeta
  text: string
}

export interface StoreResult {
  /**
   * False when the upload is gone or complete, the chunk is out of order or was stored before, or the bytes exceed the
   * declared size.
   */
  stored: boolean
  /** Only after the last chunk: the id when the snapshot is now complete. Otherwise the upload has been deleted. */
  completedId: number | null
  /** Only after the last chunk: the latest snapshot just before. */
  previous: SnapshotRow | null
}

/**
 * Stores one chunk in one transaction; a chunk sent again is not stored again (see `sentBefore`). `start` is for the
 * first chunk of a new upload. Every limit is checked in SQL again, so requests that arrive together cannot exceed one.
 */
export async function storeChunk(
  db: D1Database,
  slug: string,
  { meta, text }: Chunk,
  now: number,
  start: Removal | null,
): Promise<StoreResult> {
  const isLast = meta.idx === meta.count - 1
  const before = start ? startUpload(db, slug, meta, now, start) : []
  const after = isLast ? finishUpload(db, slug, meta.upload, now) : []
  const results = await db.batch([...before, insertChunk(db, slug, meta, text), ...after])
  const stored = results[before.length]?.meta.changes === 1
  const [previous, completed] = results.slice(before.length + 1)
  return {
    stored,
    completedId: (completed?.results[0] as { id: number } | undefined)?.id ?? null,
    previous: (previous?.results[0] as SnapshotRow | undefined) ?? null,
  }
}

/** A gate instance whose clock is still before midnight must not bring yesterday's window back. */
const ADD_CHUNKS = `ON CONFLICT (key) DO UPDATE SET
  count = CASE WHEN window_start < excluded.window_start THEN 0 ELSE count END + excluded.count,
  window_start = MAX(window_start, excluded.window_start)`

/**
 * The owner's change ended in the same data as the latest snapshot: marks that one as changed then, instead of storing
 * the data twice. Without the new time, what the app writes later would count from an older one than the device's.
 * `completed_at` moves with it, or the hub would show the edit as the owner's choice of an older copy (snapshots.ts of
 * @docs-hub/shared). Counts as one chunk of the day, or a page could use up the daily writes with the same data again and again.
 */
export async function markEdited(db: D1Database, id: number, createdAt: number, now: number): Promise<void> {
  const day = startOfDay(now)
  await db.batch([
    db
      .prepare(
        `UPDATE sync_snapshots SET edited = 1, created_at = MAX(created_at, MIN(?2, MAX(?3, created_at + 1))),
           completed_at = MAX(completed_at, ?3)
         WHERE id = ?1 AND ${chunksToday('?4')} < ?5`,
      )
      .bind(id, createdAt, now, day, dayLimit(1)),
    db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count) SELECT 'sync:day', ?1, 1 WHERE ${chunksToday('?1')} < ?2
         ${ADD_CHUNKS}`,
      )
      .bind(day, dayLimit(1)),
  ])
}

/** Deletes rows of `sync_snapshots` with their chunks. `which` is a condition on the columns, for the page `?1`. */
function deleteSnapshots(db: D1Database, which: string, ...values: unknown[]): D1PreparedStatement[] {
  const ids = `SELECT id FROM sync_snapshots WHERE slug = ?1 AND ${which}`
  return [
    db.prepare(`DELETE FROM sync_chunks WHERE snapshot_id IN (${ids})`).bind(...values),
    db.prepare(`DELETE FROM sync_snapshots WHERE id IN (${ids})`).bind(...values),
  ]
}

/**
 * Makes the row of a new upload, counts all its chunks for the day, so that it can always finish, and deletes what had
 * to make room for it. Without a new row (the upload began already, or another one took the space or the last chunks
 * of the day a moment ago) nothing is counted or deleted.
 */
function startUpload(
  db: D1Database,
  slug: string,
  meta: SyncUploadMeta,
  now: number,
  removal: Removal,
): D1PreparedStatement[] {
  const { upload, deviceId, baseVersion, size, checksum, count, createdAt, edited, reset, exclude = '' } = meta
  const isRemoved = (ids: string) => `(
    (id IN (SELECT value FROM json_each(${ids}, '$.complete')) AND id IS NOT ${IN_BACKUP}) OR
    (completed_at IS NULL AND id IN (SELECT value FROM json_each(${ids}, '$.unfinished'))))`
  const ids = JSON.stringify(removal)
  const day = startOfDay(now)
  // Only within this transaction has an upload no chunk yet.
  const isNew = (uploadId: string) => `EXISTS (
    SELECT 1 FROM sync_snapshots n WHERE n.slug = ?1 AND n.upload_id = ${uploadId}
      AND NOT EXISTS (SELECT 1 FROM sync_chunks c WHERE c.snapshot_id = n.id))`
  return [
    db
      .prepare(
        `INSERT INTO sync_snapshots
           (slug, upload_id, device_id, base_version, size, checksum, chunk_count, created_at, received_at, edited)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?16
         WHERE (SELECT COALESCE(SUM(size), 0) FROM sync_snapshots WHERE slug = ?1 AND NOT ${isRemoved('?10')})
                 + ?5 <= ?11
           AND (SELECT COALESCE(SUM(size), 0) FROM sync_snapshots WHERE NOT ${isRemoved('?10')}) + ?5 <= ?12
           AND (SELECT COUNT(*) FROM sync_snapshots
                WHERE slug = ?1 AND completed_at IS NULL AND NOT ${isRemoved('?10')}) < ?13
           AND ${chunksToday('?14')} + ?7 <= ?15
           AND ${resetOf('?1')} <= ?17
           AND ${excludeOf('?1')} = ?18
         ON CONFLICT (slug, upload_id) DO NOTHING`,
      )
      .bind(
        ...[slug, upload, deviceId, baseVersion, size, checksum, count, createdAt, now],
        ...[ids, PAGE_BUDGET_BYTES, TOTAL_BUDGET_BYTES, MAX_UNFINISHED, day, dayLimit(count)],
        ...[Number(edited), reset, exclude],
      ),
    db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count) SELECT 'sync:day', ?3, ?4 WHERE ${isNew('?2')}
         ${ADD_CHUNKS}`,
      )
      .bind(slug, upload, day, count),
    ...deleteSnapshots(db, `${isRemoved('?2')} AND ${isNew('?3')}`, slug, ids, upload),
  ]
}

function insertChunk(db: D1Database, slug: string, meta: SyncUploadMeta, text: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO sync_chunks (snapshot_id, idx, data)
       SELECT s.id, ?3, ?4 FROM sync_snapshots s
       WHERE s.slug = ?1 AND s.upload_id = ?2 AND s.completed_at IS NULL
         AND (SELECT COUNT(*) FROM sync_chunks c WHERE c.snapshot_id = s.id AND c.idx < ?3) = ?3
         AND (SELECT COALESCE(SUM(octet_length(c.data)), 0) FROM sync_chunks c
              WHERE c.snapshot_id = s.id AND c.idx <> ?3) + ?5 <= s.size
       ON CONFLICT (snapshot_id, idx) DO NOTHING`,
    )
    .bind(slug, meta.upload, meta.idx, text, meta.chunkSize)
}

/**
 * For a chunk that was not stored: true when its upload has these bytes at this place already, false when it has
 * others, null when it has none. Only reads: a chunk sent again must not cost daily D1 writes.
 */
export async function sentBefore(db: D1Database, slug: string, meta: SyncUploadMeta, text: string) {
  const row = await db
    .prepare(
      `SELECT c.data = ?4 AS same FROM sync_chunks c JOIN sync_snapshots s ON s.id = c.snapshot_id
       WHERE s.slug = ?1 AND s.upload_id = ?2 AND c.idx = ?3`,
    )
    .bind(slug, meta.upload, meta.idx, text)
    .first<{ same: number }>()
  return row ? row.same === 1 : null
}

/**
 * After the last chunk: reads the latest snapshot, then completes the upload if it is whole and not the same data as
 * the latest, or else deletes it, then prunes. One transaction, so two uploads that finish together see each other.
 */
function finishUpload(db: D1Database, slug: string, upload: string, now: number): D1PreparedStatement[] {
  const latest = (columns: string) =>
    `SELECT ${columns} FROM sync_snapshots WHERE slug = ?1 AND completed_at IS NOT NULL ${LATEST_FIRST} LIMIT 1`
  return [
    db.prepare(latest(COLUMNS)).bind(slug),
    // created_at: a device clock that is ahead must not win every conflict, so the gate's clock caps it. But the clocks
    // of two gate instances differ too: an upload based on the latest snapshot may always go just above it. Not above a
    // copy that the hub has made the latest again since: that counts as a change made then (D-70).
    db
      .prepare(
        `UPDATE sync_snapshots AS s SET
           completed_at = ?3,
           created_at = MIN(s.created_at, MAX(?3, COALESCE((${latest('created_at')}), 0) + 1))
         WHERE s.slug = ?1 AND s.upload_id = ?2 AND s.completed_at IS NULL
           AND s.checksum IS NOT (${latest('checksum')})
           AND s.chunk_count = (SELECT COUNT(*) FROM sync_chunks c WHERE c.snapshot_id = s.id)
           AND s.size = (SELECT SUM(octet_length(c.data)) FROM sync_chunks c WHERE c.snapshot_id = s.id)
         RETURNING id`,
      )
      .bind(slug, upload, now),
    ...deleteSnapshots(db, 'upload_id = ?2 AND completed_at IS NULL', slug, upload),
    // By upload order: a version that lost a conflict has an old created_at and must not go as soon as it is saved. What
    // an app writes by itself, perhaps every minute, must not push out a change the owner made; only the newest few of
    // it keep their place (inKeepOrder). The latest one and the one being backed up stay in addition, so two more than
    // SYNC_KEEP_SNAPSHOTS can remain.
    ...deleteSnapshots(
      db,
      `completed_at IS NOT NULL AND id IS NOT (${latest('id')}) AND id IS NOT ${IN_BACKUP} AND id NOT IN (
         SELECT id FROM (
           SELECT id, upload_id, edited, ROW_NUMBER() OVER (PARTITION BY edited ORDER BY id DESC) AS place
           FROM sync_snapshots WHERE slug = ?1 AND completed_at IS NOT NULL)
         ORDER BY upload_id = ?2 DESC, (edited = 0 AND place <= ?4) DESC, edited DESC, id DESC LIMIT ?3)`,
      ...[slug, upload, SYNC_KEEP_SNAPSHOTS, SYNC_KEEP_UNEDITED],
    ),
  ]
}
