import type { Db } from '@docs-hub/db'
import { BACKUP_PROGRESS_KEY, type BackupPage, type BackupSnapshot, FIRST_EDIT_MS } from '@docs-hub/shared'
import { z } from 'zod'

// Reads app data snapshots for the backup (contract in @docs-hub/shared backup.ts). Plain SQL on the D1 binding: SQLite
// does the picking, so a run or request only ever holds one chunk. Column names are those of
// packages/db/src/schema.ts.

/**
 * `s` is the latest snapshot of its page, as apps/gate/src/sync-protocol.ts defines it: the completed one with the
 * highest `created_at`, not the last to arrive. A device that lost a conflict uploads its older version afterwards.
 * One pass over the table: comparing each snapshot with the others of its page read four times the rows, 288 times a
 * day, and the gate needs the same daily limit of D1.
 */
const IS_LATEST = `s.id IN (SELECT id FROM (
  SELECT id, row_number() OVER (PARTITION BY slug ORDER BY created_at DESC, id DESC) AS place
  FROM sync_snapshots WHERE completed_at IS NOT NULL) WHERE place = 1)`

/** A kv_cache value as JSON; one that is not JSON counts as empty, or it would fail every statement for every page. */
const json = (value: string) => `iif(json_valid(${value}), ${value}, '{}')`

/**
 * kv_cache key, followed by the slug, of what must outlive the snapshots the gate prunes: JSON `{begunAt, doneAt}`
 * (epoch ms) of the last copy of that page. Never expires; deleted with the page's data (catalog/reconcile.ts).
 */
export const BACKUP_PAGE_PREFIX = 'backup:page:'
const pageTime = (field: 'begunAt' | 'doneAt') =>
  `(SELECT ${json('k.value')} ->> '$.${field}' FROM kv_cache k WHERE k.key = '${BACKUP_PAGE_PREFIX}' || s.slug)`

/**
 * Between the beginnings of two copies of one page, so that one in constant use makes at most four commits a day. Well
 * below a day: a change that just missed a copy of the largest snapshot must still be committed within 24 hours.
 */
export const BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000

/** `created_at` comes from the device, and one outside the range of Date must not break the backup of every page. */
const iso = (ms: number) => new Date(Math.min(ms, 8.64e15)).toISOString()

interface SnapshotRow {
  id: number
  slug: string
  device_id: string
  size: number
  checksum: string
  chunk_count: number
  created_at: number
}

const toSnapshot = (row: SnapshotRow): Omit<BackupSnapshot, 'backedUpAt'> => ({
  id: row.id,
  createdAt: row.created_at < FIRST_EDIT_MS ? null : iso(row.created_at),
  size: row.size,
  checksum: row.checksum,
  deviceId: row.device_id,
  chunks: row.chunk_count,
})

export async function listBackupPages(db: Db): Promise<BackupPage[]> {
  const { results } = await db.$client
    .prepare(
      `SELECT s.*, coalesce(p.title, s.slug) AS title, ${pageTime('doneAt')} AS last_backup_at
        FROM sync_snapshots s LEFT JOIN pages p ON p.slug = s.slug WHERE ${IS_LATEST} ORDER BY s.slug`,
    )
    .all<SnapshotRow & { title: string; backed_up_at: number | null; last_backup_at: number | null }>()
  return results.map((row) => ({
    slug: row.slug,
    title: row.title,
    snapshot: { ...toSnapshot(row), backedUpAt: row.backed_up_at === null ? null : iso(row.backed_up_at) },
    lastBackupAt: row.last_backup_at === null ? null : iso(row.last_backup_at),
  }))
}

const chunkStatement = (db: Db, snapshotId: number, idx: number) =>
  db.$client
    .prepare(
      `SELECT c.data FROM sync_chunks c JOIN sync_snapshots s ON s.id = c.snapshot_id
        WHERE c.snapshot_id = ?1 AND c.idx = ?2 AND s.completed_at IS NOT NULL`,
    )
    .bind(snapshotId, idx)

/** Null when there is no such chunk. */
export const readChunk = (db: Db, snapshotId: number, idx: number): Promise<string | null> =>
  chunkStatement(db, snapshotId, idx).first<string>('data')

/** How far the copy of one snapshot got; kept in kv_cache between cron runs. */
const ProgressSchema = z.object({
  snapshotId: z.number(),
  payloadVersion: z.number().nullable(),
  /** Blob SHAs of the chunks already in the backup repo, in order; their number is the chunk to copy next. */
  blobs: z.array(z.string()),
  /** Runs that began the next chunk; a run that was killed cannot say so itself. */
  tries: z.number(),
})
export type BackupProgress = z.infer<typeof ProgressSchema>

/**
 * Blobs no commit uses are not kept forever by GitHub, so progress that stopped for this long starts over. The cron's
 * purge deletes the expired row.
 */
const PROGRESS_TTL_MS = 3 * 24 * 60 * 60 * 1000

export interface BackupJob {
  slug: string
  snapshot: Omit<BackupSnapshot, 'backedUpAt'>
  /** SnapshotManifest.customer: a page that changes hands loses its snapshots, so they are this customer's. */
  customer: string | null | undefined
  progress: BackupProgress
}

/**
 * What the cron copies now: the snapshot it has begun, even when a newer one has arrived since (or a page in constant
 * use would never finish one), otherwise the latest of the page whose last copy began the longest ago, and at least
 * BACKUP_INTERVAL_MS ago. The beginning counts, not the end, so a page whose copies never finish takes turns with the
 * others. A begun snapshot that was deleted matches no row (ids are never reused), so another one takes its place. A
 * snapshot with a missing row is skipped: it cannot be copied.
 */
export async function nextBackupJob(db: Db, now: number): Promise<BackupJob | null> {
  const row = await db.$client
    .prepare(
      `WITH progress AS (SELECT value, ${json('value')} ->> '$.snapshotId' AS snapshot_id FROM kv_cache WHERE key = ?1)
        SELECT s.*, g.value AS progress, p.slug IS NOT NULL AS known, p.customer
        FROM sync_snapshots s LEFT JOIN progress g ON g.snapshot_id = s.id LEFT JOIN pages p ON p.slug = s.slug
        WHERE s.backed_up_at IS NULL AND (g.snapshot_id IS NOT NULL
            OR (${IS_LATEST} AND coalesce(${pageTime('begunAt')}, 0) <= ?2))
          AND s.chunk_count = (SELECT count(*) FROM sync_chunks WHERE snapshot_id = s.id)
        ORDER BY g.snapshot_id IS NULL, ${pageTime('begunAt')}, s.completed_at LIMIT 1`,
    )
    .bind(BACKUP_PROGRESS_KEY, now - BACKUP_INTERVAL_MS)
    .first<SnapshotRow & { progress: string | null; known: number; customer: string | null }>()
  if (!row) return null
  const saved = row.progress === null ? null : ProgressSchema.safeParse(JSON.parse(row.progress))
  if (saved?.success === false) {
    // Written by another version of this code; without this it would fail every run until it expires.
    await dropProgress(db, row.id)
    throw new Error('Unreadable backup progress')
  }
  const progress = saved?.data ?? { snapshotId: row.id, payloadVersion: null, blobs: [], tries: 0 }
  return { slug: row.slug, snapshot: toSnapshot(row), customer: row.known ? row.customer : undefined, progress }
}

/**
 * Writes nothing when the snapshot is backed up or gone: a run held up for minutes would replace the progress of the
 * copy that other runs have begun since.
 */
const progressStatement = (db: Db, progress: BackupProgress, now: number) =>
  db.$client
    .prepare(
      `INSERT INTO kv_cache (key, value, expires_at)
        SELECT ?1, ?2, ?3 FROM sync_snapshots WHERE id = ?4 AND backed_up_at IS NULL
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
    )
    .bind(BACKUP_PROGRESS_KEY, JSON.stringify(progress), now + PROGRESS_TTL_MS, progress.snapshotId)

export async function saveProgress(db: Db, progress: BackupProgress, now: number): Promise<void> {
  await progressStatement(db, progress, now).run()
}

/** Leaves the progress of any other snapshot. */
const dropStatement = (db: Db, snapshotId: number) =>
  db.$client
    .prepare(`DELETE FROM kv_cache WHERE key = ?1 AND ${json('value')} ->> '$.snapshotId' = ?2`)
    .bind(BACKUP_PROGRESS_KEY, snapshotId)

export async function dropProgress(db: Db, snapshotId: number): Promise<void> {
  await dropStatement(db, snapshotId).run()
}

/** Notes a time of the snapshot's page; nothing when the page was deleted, or the next one of that slug would get it. */
const setPageTime = (db: Db, snapshotId: number, field: 'begunAt' | 'doneAt', at: number) =>
  db.$client
    .prepare(
      `INSERT INTO kv_cache (key, value, expires_at)
        SELECT '${BACKUP_PAGE_PREFIX}' || slug, json_object('${field}', CAST(?2 AS INTEGER)), NULL
        FROM sync_snapshots WHERE id = ?1
        ON CONFLICT (key) DO UPDATE SET value = json_set(${json('value')}, '$.${field}', CAST(?2 AS INTEGER))`,
    )
    .bind(snapshotId, at)

/**
 * Reads the next chunk and counts the try, with the first one also the page's turn. Both in one batch, so the count is
 * stored before the Worker has to decode the text: a run killed by its CPU limit is counted too. Null when the chunk is
 * gone, or the snapshot was backed up meanwhile.
 */
export async function beginChunk(db: Db, progress: BackupProgress, now: number): Promise<string | null> {
  const { snapshotId, blobs, tries } = progress
  const statements = [
    progressStatement(db, { ...progress, tries: tries + 1 }, now),
    chunkStatement(db, snapshotId, blobs.length),
  ]
  if (blobs.length === 0 && tries === 0) statements.unshift(setPageTime(db, snapshotId, 'begunAt', now))
  const results = await db.$client.batch<{ data: string }>(statements)
  return results.at(-1)?.results[0]?.data ?? null
}

/**
 * Whether the snapshot still has to be committed. A run held up for minutes must not put it over a newer one that other
 * runs have copied since, nor bring back the data of a page that was deleted.
 */
export async function isWaiting(db: Db, snapshotId: number): Promise<boolean> {
  const row = await db.$client
    .prepare('SELECT 1 FROM sync_snapshots WHERE id = ?1 AND backed_up_at IS NULL')
    .bind(snapshotId)
    .first()
  return row !== null
}

export async function markBackedUp(db: Db, snapshotId: number, now: number): Promise<void> {
  const d1 = db.$client
  await d1.batch([
    d1.prepare('UPDATE sync_snapshots SET backed_up_at = ?2 WHERE id = ?1').bind(snapshotId, now),
    setPageTime(db, snapshotId, 'doneAt', now),
    dropStatement(db, snapshotId),
  ])
}
