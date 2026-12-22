import type { Db } from '@docs-hub/db'
import type { CatalogVisibility, PageAccess, PasswordRecord, SetVisibility } from '@docs-hub/shared'

// Reads and changes the access rule and share links of a page (docs/ARCHITECTURE.md §5). Every change is one D1 batch
// (one transaction) that ends by reading the new state, so a crash cannot leave a page half open.
//
// A write only applies while the page is in the catalog: a removed page keeps its page_access row at `private` (D-41),
// and opening that row would hand its access to the next page that uses the slug. Plain SQL on the D1 binding, because
// Drizzle 0.45 cannot express these conditional inserts; column names are those of packages/db/src/schema.ts.

type Statement = [sql: string, ...params: (string | number)[]]

export interface AccessState {
  /** The rule and the links; null when the page is not in the catalog. */
  access: Omit<PageAccess, 'url'> | null
  /** Entry file of the page, for its URL. */
  entry: string
}

/** The state after a write. */
export interface AccessChange extends AccessState {
  /** False when a condition of the write did not hold: `access` tells which. */
  changed: boolean
}

const IN_CATALOG = 'EXISTS (SELECT 1 FROM pages WHERE pages.slug = ?1)'

/** A page without a row is private with cred_version 1, which are the column defaults. */
const ensureRow = (slug: string): Statement => [
  'INSERT INTO page_access (slug) SELECT slug FROM pages WHERE slug = ?1 ON CONFLICT (slug) DO NOTHING',
  slug,
]

const revokeLinks = (slug: string, at: number): Statement => [
  `UPDATE share_links SET revoked_at = ?2 WHERE slug = ?1 AND revoked_at IS NULL AND ${IN_CATALOG}`,
  slug,
  at,
]

interface AccessRow {
  visibility: CatalogVisibility
  has_password: number
  entry: string
}

interface LinkRow {
  id: number
  label: string
  expires_at: number
  revoked_at: number | null
  last_used_at: number | null
  use_count: number
}

const isoOrNull = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

/** Runs `write` (the statement `changed` reports on) and `more` in one batch with the reads of the resulting state. */
async function run(db: Db, slug: string, write?: Statement, ...more: Statement[]): Promise<AccessChange> {
  const d1 = db.$client
  const writes = write ? [ensureRow(slug), write, ...more] : []
  const reads: Statement[] = [
    // Never selects the hash, the salt or cred_version: no answer of the API may carry them.
    [
      `SELECT coalesce(a.visibility, 'private') AS visibility, a.password_hash IS NOT NULL AS has_password, pages.entry
        FROM pages LEFT JOIN page_access a ON a.slug = pages.slug WHERE pages.slug = ?1`,
      slug,
    ],
    [
      `SELECT id, label, expires_at, revoked_at, last_used_at, use_count FROM share_links
        WHERE slug = ?1 ORDER BY id DESC`,
      slug,
    ],
  ]
  const results = await d1.batch(
    [...writes, ...reads].map(([statement, ...params]) => d1.prepare(statement).bind(...params)),
  )
  const changed = write !== undefined && (results[1]?.meta.changes ?? 0) > 0
  const row = results.at(-2)?.results[0] as AccessRow | undefined
  if (!row) return { changed, access: null, entry: '' }
  const links = (results.at(-1)?.results ?? []) as unknown as LinkRow[]
  return {
    changed,
    entry: row.entry,
    access: {
      slug,
      visibility: row.visibility,
      hasPassword: row.has_password === 1,
      links: links.map((link) => ({
        id: link.id,
        label: link.label,
        expiresAt: new Date(link.expires_at).toISOString(),
        revokedAt: isoOrNull(link.revoked_at),
        lastUsedAt: isoOrNull(link.last_used_at),
        useCount: link.use_count,
      })),
    },
  }
}

export function readAccess(db: Db, slug: string): Promise<AccessState> {
  return run(db, slug)
}

/** Not changed when the page is `gone`, or for `password` while no password is set. */
export function setVisibility(
  db: Db,
  slug: string,
  visibility: SetVisibility['visibility'],
  at: number,
): Promise<AccessChange> {
  return run(db, slug, [
    `UPDATE page_access SET visibility = ?2, updated_at = ?3
      WHERE slug = ?1 AND visibility <> 'gone' AND (?2 <> 'password' OR password_hash IS NOT NULL) AND ${IN_CATALOG}`,
    slug,
    visibility,
    at,
  ])
}

/** Stores the password, moves the page to `password` and ends every older access cookie. Not changed when `gone`. */
export function setPassword(db: Db, slug: string, record: PasswordRecord, at: number): Promise<AccessChange> {
  return run(db, slug, [
    `UPDATE page_access SET visibility = 'password', password_hash = ?2, password_salt = ?3,
        cred_version = cred_version + 1, updated_at = ?4
      WHERE slug = ?1 AND visibility <> 'gone' AND ${IN_CATALOG}`,
    slug,
    record.hash,
    record.salt,
    at,
  ])
}

/** Adds a share link, then first in `access.links`. Not changed unless the page is at `link`. */
export function addShareLink(
  db: Db,
  slug: string,
  link: { tokenHash: string; label: string; expiresAt: number },
): Promise<AccessChange> {
  return run(db, slug, [
    `INSERT INTO share_links (slug, token_hash, label, expires_at)
      SELECT slug, ?2, ?3, ?4 FROM page_access WHERE slug = ?1 AND visibility = 'link' AND ${IN_CATALOG}`,
    slug,
    link.tokenHash,
    link.label,
    link.expiresAt,
  ])
}

/** Not changed when the page has no such link or it was already revoked. */
export function revokeShareLink(db: Db, slug: string, id: number, at: number): Promise<AccessChange> {
  return run(db, slug, [
    'UPDATE share_links SET revoked_at = ?3 WHERE slug = ?1 AND id = ?2 AND revoked_at IS NULL',
    slug,
    id,
    at,
  ])
}

/**
 * `gone` for everyone: ends every access cookie, revokes every link and forgets the password, so nothing that opened
 * the page before opens it after it is put back. Not changed when already `gone`.
 */
export function takeDown(db: Db, slug: string, at: number): Promise<AccessChange> {
  return run(
    db,
    slug,
    [
      `UPDATE page_access SET visibility = 'gone', password_hash = NULL, password_salt = NULL,
          cred_version = cred_version + 1, updated_at = ?2
        WHERE slug = ?1 AND visibility <> 'gone' AND ${IN_CATALOG}`,
      slug,
      at,
    ],
    revokeLinks(slug, at),
  )
}

/** Back to `private`, never to the level the page had before. Not changed when the page is not `gone`. */
export function putBack(db: Db, slug: string, at: number): Promise<AccessChange> {
  return run(db, slug, [
    `UPDATE page_access SET visibility = 'private', updated_at = ?2
      WHERE slug = ?1 AND visibility = 'gone' AND ${IN_CATALOG}`,
    slug,
    at,
  ])
}
