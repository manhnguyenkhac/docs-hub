import type { Db } from '@docs-hub/db'
import { ACCESS_LOG_DAYS, DENIED_LOG_DAYS } from '@docs-hub/shared'

// Rows D1 only needs for a while (docs/ARCHITECTURE.md §5). Plain SQL in one batch, like the reconcile: the cron has
// the same 10 ms CPU as a request, and the query builder's per-statement cost dominated there (D-48).

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** Rows deleted per table and run; a backlog is worked off by later runs. */
export const PURGE_LIMIT = 500

/**
 * Table and time column names are those of packages/db/src/schema.ts; a NULL time (kv_cache) is never purged. A rule
 * with `forgetMs` only looks at rows younger than that.
 */
const RULES: { table: string; column: string; keepMs: number; only?: string; forgetMs?: number }[] = [
  { table: 'webhook_deliveries', column: 'received_at', keepMs: 30 * DAY_MS },
  { table: 'kv_cache', column: 'expires_at', keepMs: 0 },
  // The gate refuses an expired grant itself. The extra hour keeps a used `jti` known even if its clock runs late.
  { table: 'used_grants', column: 'expires_at', keepMs: HOUR_MS },
  { table: 'rate_limits', column: 'window_start', keepMs: DAY_MS },
  { table: 'access_log', column: 'at', keepMs: ACCESS_LOG_DAYS * DAY_MS },
  // Anybody can cause refusals, up to 4,320 rows a day (apps/gate access-log.ts); visits are what the owner looks up.
  // Without the lower bound every run would read all visits of the last 180 days to find them. Refusals that a long
  // outage of the cron left behind go with the rule above.
  {
    table: 'access_log',
    column: 'at',
    keepMs: DENIED_LOG_DAYS * DAY_MS,
    only: "kind = 'denied'",
    forgetMs: (DENIED_LOG_DAYS + 2) * DAY_MS,
  },
]

/**
 * An upload without its last chunk after this long is given up. The gate deletes such uploads when the same page sends
 * its next one; until then they take up the space all pages share (apps/gate sync-store.ts).
 */
const ABANDONED_UPLOAD_MS = HOUR_MS

export async function purgeExpired(db: Db, now: number, limit = PURGE_LIMIT): Promise<void> {
  const d1 = db.$client
  const abandoned = `SELECT id FROM sync_snapshots WHERE completed_at IS NULL AND received_at < ?1 ORDER BY id LIMIT ?2`
  await d1.batch([
    ...RULES.map(({ table, column, keepMs, only = '1', forgetMs }) =>
      d1
        .prepare(
          `DELETE FROM ${table} WHERE rowid IN
           (SELECT rowid FROM ${table} WHERE ${column} < ?1 AND ${column} >= ?3 AND ${only} LIMIT ?2)`,
        )
        .bind(now - keepMs, limit, forgetMs === undefined ? 0 : now - forgetMs),
    ),
    // The chunks first: they are found through the rows of their uploads.
    ...[
      `DELETE FROM sync_chunks WHERE snapshot_id IN (${abandoned})`,
      `DELETE FROM sync_snapshots WHERE id IN (${abandoned})`,
    ].map((statement) => d1.prepare(statement).bind(now - ABANDONED_UPLOAD_MS, limit)),
  ])
}
