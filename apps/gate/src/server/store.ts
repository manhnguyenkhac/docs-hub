// Every D1 statement of the gate, with the column names of packages/db/src/schema.ts. Plain prepared statements: the
// gate loads neither Drizzle nor @docs-hub/db (cold-start CPU). Errors are thrown on: the caller refuses the request.
import type { PasswordRecord } from '@docs-hub/shared/gate'
import { GateSetupError } from './config.ts'

const VISIBILITIES = ['private', 'password', 'link', 'public', 'gone'] as const
export type Visibility = (typeof VISIBILITIES)[number]

/** Who a request was let in as, or `denied` (`access_log.kind`). */
export type AccessKind = 'owner' | 'password' | 'link' | 'denied'

export interface PageRule {
  visibility: Visibility
  /** Cookies made under another value stop working. */
  credVersion: number
  password: PasswordRecord | null
}

/** A page without a row is private with cred_version 1 (D-41, D-48). */
const DEFAULT_RULE: PageRule = { visibility: 'private', credVersion: 1, password: null }

export async function readPageRule(db: D1Database, slug: string): Promise<PageRule> {
  const row = await db
    .prepare('SELECT visibility, cred_version, password_hash, password_salt FROM page_access WHERE slug = ?1')
    .bind(slug)
    .first<{ visibility: string; cred_version: number; password_hash: string | null; password_salt: string | null }>()
  if (!row) return DEFAULT_RULE
  const visibility = VISIBILITIES.find((known) => known === row.visibility)
  if (!visibility) throw new GateSetupError('page_access has an unknown visibility')
  return {
    visibility,
    credVersion: row.cred_version,
    password:
      row.password_hash !== null && row.password_salt !== null
        ? { hash: row.password_hash, salt: row.password_salt }
        : null,
  }
}

/** Uses up a grant; false when it was used before. One statement, so two requests cannot both win. */
export async function burnGrant(db: D1Database, grant: { jti: string; expiresAt: number }): Promise<boolean> {
  const { meta } = await db
    .prepare('INSERT INTO used_grants (jti, expires_at) VALUES (?1, ?2) ON CONFLICT (jti) DO NOTHING')
    .bind(grant.jti, grant.expiresAt)
    .run()
  return meta.changes === 1
}

// --- Share links ---

export interface ShareLink {
  id: number
  /** Epoch milliseconds. */
  expiresAt: number
}

/**
 * The share link with this token hash, or with the id a cookie was made from: only when it belongs to the page and is
 * neither revoked nor expired.
 */
export async function findShareLink(
  db: D1Database,
  slug: string,
  column: 'token_hash' | 'id',
  value: string | number,
  now: number,
): Promise<ShareLink | null> {
  const row = await db
    .prepare(
      `SELECT id, expires_at FROM share_links
       WHERE ${column} = ?1 AND slug = ?2 AND revoked_at IS NULL AND expires_at > ?3`,
    )
    .bind(value, slug, now)
    .first<{ id: number; expires_at: number }>()
  return row && { id: row.id, expiresAt: row.expires_at }
}

export async function countShareLinkUse(db: D1Database, id: number, now: number): Promise<void> {
  await db
    .prepare('UPDATE share_links SET use_count = use_count + 1, last_used_at = ?2 WHERE id = ?1')
    .bind(id, now)
    .run()
}

// --- Password attempts: fixed windows that start with the first attempt ---

export interface AttemptLimit {
  key: string
  max: number
  windowMs: number
}

/** The limits of `?1` (JSON), and the counters of those whose window is still open. */
const OPEN_WINDOWS = `WITH limits AS (
    SELECT value ->> '$.key' AS key, value ->> '$.max' AS max, value ->> '$.windowMs' AS window_ms FROM json_each(?1)
  ), open_windows AS (
    SELECT r.*, l.max, r.window_start + l.window_ms AS ends_at
    FROM limits l JOIN rate_limits r ON r.key = l.key WHERE r.window_start + l.window_ms > ?2
  )`

/**
 * Takes one attempt of every limit, or of none when one of them is used up. Returns null, or the time when an attempt is
 * possible again. One statement, before the password is hashed: requests that arrive together cannot share an attempt.
 * A blocked attempt writes nothing, not even a counter for a new network: a flood must not use up the daily D1 writes
 * the gate needs to burn grants.
 */
export async function takeAttempt(db: D1Database, limits: AttemptLimit[], now: number): Promise<number | null> {
  const json = JSON.stringify(limits)
  const { meta } = await db
    .prepare(
      `${OPEN_WINDOWS}
       INSERT INTO rate_limits (key, window_start, count)
       SELECT l.key, COALESCE(o.window_start, ?2), COALESCE(o.count, 0) + 1
       FROM limits l LEFT JOIN open_windows o ON o.key = l.key
       WHERE NOT EXISTS (SELECT 1 FROM open_windows WHERE count >= max)
       ON CONFLICT (key) DO UPDATE SET window_start = excluded.window_start, count = excluded.count`,
    )
    .bind(json, now)
    .run()
  if (meta.changes > 0) return null
  const blocked = await db
    .prepare(`${OPEN_WINDOWS} SELECT MAX(ends_at) AS until FROM open_windows WHERE count >= max`)
    .bind(json, now)
    .first<{ until: number | null }>()
  return blocked?.until ?? now
}

/** After a right password: forget the attempts of this network and give the page its attempt back. */
export async function returnAttempts(db: D1Database, networkKey: string, pageKey: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE key = ?1').bind(networkKey),
    db.prepare('UPDATE rate_limits SET count = count - 1 WHERE key = ?1 AND count > 0').bind(pageKey),
  ])
}

// --- Access log ---

export interface AccessLogEntry {
  slug: string
  at: number
  kind: AccessKind
  ipHash: string
  /** Pathname only: the query can carry a share token. */
  path: string
}

/**
 * A refusal above `denied.max` per window, all pages together, is not written; a visit by somebody let in is, once per
 * page, network and kind in `visitMs`.
 */
export async function writeAccessLog(
  db: D1Database,
  entry: AccessLogEntry,
  denied: { max: number; windowMs: number },
  visitMs: number,
): Promise<void> {
  const { slug, at, kind, ipHash, path } = entry
  await db
    .prepare(
      `INSERT INTO access_log (slug, at, kind, ip_hash, path) SELECT ?1, ?2, ?3, ?4, ?5
       WHERE CASE WHEN ?3 = 'denied' THEN (SELECT COUNT(*) FROM access_log WHERE at > ?6 AND kind = 'denied') < ?7
         ELSE NOT EXISTS (SELECT 1 FROM access_log WHERE slug = ?1 AND at > ?8 AND kind = ?3 AND ip_hash IS ?4) END`,
    )
    .bind(slug, at, kind, ipHash, path, at - denied.windowMs, denied.max, at - visitMs)
    .run()
}
