import type { Db } from '@docs-hub/db'
import { type PageSnapshot, type PageSnapshots, SYNC_EXCLUDE_PREFIX, SYNC_RESET_PREFIX } from '@docs-hub/shared'

// The saved app data of one page (contract in @docs-hub/shared snapshots.ts). Plain SQL on the D1 binding, as for the
// other reads of sync_snapshots; column names are those of packages/db/src/schema.ts.

/** The order in which the gate, sync.js and the backup cron pick the current copy (apps/gate/src/sync-protocol.ts). */
const CURRENT_FIRST = 'ORDER BY created_at DESC, id DESC'
/** Characters of the device's UUID that the owner sees. */
const DEVICE_LABEL_LENGTH = 8

interface SnapshotRow {
  id: number
  device_id: string
  size: number
  checksum: string
  chunk_count: number
  created_at: number
  completed_at: number
  backed_up_at: number | null
}

/** `created_at` comes from a device: one outside the range of Date must not hide the other copies. */
const iso = (ms: number) => new Date(Math.min(Math.max(ms, 0), 8.64e15)).toISOString()

const toSnapshot = (row: SnapshotRow, index: number): PageSnapshot => ({
  id: row.id,
  createdAt: iso(row.created_at),
  receivedAt: iso(row.completed_at),
  size: row.size,
  checksum: row.checksum,
  chunks: row.chunk_count,
  device: row.device_id.slice(0, DEVICE_LABEL_LENGTH),
  current: index === 0,
  backedUp: row.backed_up_at !== null,
})

/** The list of names and the mark `missing` come from catalog/sync-exclude.ts. */
const pageStatement = (db: Db, slug: string) =>
  db.$client
    .prepare(
      `SELECT p.sync, k.value ->> '$.names' AS names, k.value ->> '$.missing' AS missing
        FROM pages p LEFT JOIN kv_cache k ON k.key = '${SYNC_EXCLUDE_PREFIX}' || p.slug AND json_valid(k.value)
        WHERE p.slug = ?1`,
    )
    .bind(slug)
const listStatement = (db: Db, slug: string) =>
  db.$client
    .prepare(
      `SELECT id, device_id, size, checksum, chunk_count, created_at, completed_at, backed_up_at
        FROM sync_snapshots WHERE slug = ?1 AND completed_at IS NOT NULL ${CURRENT_FIRST}`,
    )
    .bind(slug)

function readResults(page: D1Result | undefined, list: D1Result | undefined): PageSnapshots | null {
  const row = page?.results[0] as { sync: number; names: string | null; missing: string | null } | undefined
  if (!row) return null
  const sync = row.sync === 1
  const exclusions = row.names ? (JSON.parse(row.names) as string[]) : []
  return {
    sync,
    ...(sync && row.missing && { missingExclusions: JSON.parse(row.missing) as string[] }),
    ...(exclusions.length > 0 && { exclusions }),
    snapshots: ((list?.results ?? []) as SnapshotRow[]).map(toSnapshot),
  }
}

/** Null when the page is not in the catalog. */
export async function listSnapshots(db: Db, slug: string): Promise<PageSnapshots | null> {
  const [page, list] = await db.$client.batch([pageStatement(db, slug), listStatement(db, slug)])
  return readResults(page, list)
}

/**
 * Makes a complete copy of the page the current one by putting it first in the order above, as if it had been edited
 * now: a device with a later edit still wins. No data is copied, and the copy that was current stays in the list.
 * `backed_up_at` is cleared because the backup repo holds another copy by now. Nothing is written when the copy is
 * current already, incomplete, gone or of another page; the answer is the list after it, so the caller sees which.
 */
export async function makeCurrent(db: Db, slug: string, id: number, now: number): Promise<PageSnapshots | null> {
  const first = (column: string) =>
    `(SELECT ${column} FROM sync_snapshots WHERE slug = ?1 AND completed_at IS NOT NULL ${CURRENT_FIRST} LIMIT 1)`
  const [, page, list] = await db.$client.batch([
    db.$client
      .prepare(
        `UPDATE sync_snapshots SET created_at = max(?3, ${first('created_at')} + 1), backed_up_at = NULL
          WHERE id = ?2 AND slug = ?1 AND completed_at IS NOT NULL AND id <> ${first('id')}
            AND EXISTS (SELECT 1 FROM pages WHERE pages.slug = ?1)`,
      )
      .bind(slug, id, now),
    pageStatement(db, slug),
    listStatement(db, slug),
  ])
  return readResults(page, list)
}

export interface ImportPage {
  sync: boolean
  /** Taken down: the gate lets nobody in, not even the owner's devices. */
  gone: boolean
  customer: string | null
  /** SnapshotImportRules.reset. */
  reset: number
  /** SnapshotImportRules.excluded; null without a note that can be read: then the gate does not sync the page. */
  excluded: string[] | null
}

/** What decides whether and how a copy from a backup may be stored for the page; null when it is not in the catalog. */
export async function readImportPage(db: Db, slug: string): Promise<ImportPage | null> {
  const row = await db.$client
    .prepare(
      `SELECT p.sync, p.customer, coalesce(a.visibility = 'gone', 0) AS gone,
          coalesce((SELECT CAST(value AS INTEGER) FROM kv_cache WHERE key = '${SYNC_RESET_PREFIX}' || ?1), 0) AS reset,
          (SELECT iif(json_valid(value), value ->> '$.names', NULL) FROM kv_cache
            WHERE key = '${SYNC_EXCLUDE_PREFIX}' || ?1) AS excluded
        FROM pages p LEFT JOIN page_access a ON a.slug = p.slug WHERE p.slug = ?1`,
    )
    .bind(slug)
    .first<{ sync: number; customer: string | null; gone: number; reset: number; excluded: string | null }>()
  if (!row) return null
  const { customer, reset } = row
  const excluded = row.excluded === null ? null : (JSON.parse(row.excluded) as string[])
  return { sync: row.sync === 1, gone: row.gone === 1, customer, reset, excluded }
}
