import type { Db } from '@docs-hub/db'
import {
  ACCESS_LOG_PAGE_SIZE,
  type AccessLogEntry,
  type AccessLogQuery,
  type AccessLogResponse,
  DENIED_LOG_DAYS,
} from '@docs-hub/shared'

// Reading the gate's access log (contract in @docs-hub/shared access-log.ts). Plain SQL on the D1 binding, as for the
// other lists; column names are those of packages/db/src/schema.ts. `ip_hash` is never selected.

const DAY_MS = 24 * 60 * 60 * 1000

interface LogRow extends Omit<AccessLogEntry, 'at'> {
  at: number
}

/**
 * One row more than an answer has, to know whether there are others. `(at, id)` is the order of both indexes, `at` and
 * `(slug, at)`, because SQLite ends every index entry with the rowid: rows of the same millisecond are neither skipped
 * nor repeated, and nothing is sorted.
 */
export function accessLogStatement(db: Db, { slug, kind, before }: AccessLogQuery, now: number): D1PreparedStatement {
  const where: string[] = []
  const values: (string | number)[] = []
  if (slug !== undefined) {
    where.push('log.slug = ?')
    values.push(slug)
  }
  if (kind !== undefined) {
    where.push('log.kind = ?')
    values.push(kind)
  }
  if (kind === 'denied') {
    // No index has the kind. Older refusals are gone or about to go, so the search for them need not read every visit
    // of the last 180 days: D1 has a daily limit of rows read, which the gate shares.
    where.push('log.at >= ?')
    values.push(now - DENIED_LOG_DAYS * DAY_MS)
  }
  if (before !== undefined) {
    where.push('(log.at, log.id) < (?, ?)')
    values.push(before.at, before.id)
  }
  return db.$client
    .prepare(
      `SELECT log.id, log.slug, pages.title, log.kind, log.path, log.at
       FROM access_log AS log LEFT JOIN pages ON pages.slug = log.slug
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY log.at DESC, log.id DESC LIMIT ?`,
    )
    .bind(...values, ACCESS_LOG_PAGE_SIZE + 1)
}

export async function readAccessLog(db: Db, query: AccessLogQuery, now: number): Promise<AccessLogResponse> {
  const { results } = await accessLogStatement(db, query, now).all<LogRow>()
  const rows = results.slice(0, ACCESS_LOG_PAGE_SIZE)
  const last = results.length > rows.length ? rows.at(-1) : undefined
  return {
    entries: rows.map((row) => ({ ...row, at: new Date(row.at).toISOString() })),
    next: last ? `${last.at}-${last.id}` : null,
  }
}
