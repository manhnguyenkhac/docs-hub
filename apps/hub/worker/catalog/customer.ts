import type { Db } from '@docs-hub/db'
import type { CustomerNames } from '@docs-hub/shared'

// A page that goes to another customer loses its access rules, share links and saved data (D-41, D-48); one whose
// customer name is only corrected keeps them. The owner says which it is (customerChange in @docs-hub/shared). Right
// after `main` moved, the hub writes the new name into the catalog (recordCustomer in reconcile.ts). A correction is
// also noted in D1 before `main` moves, for when that write is lost: the push webhook then finds the note. A change
// that came in by `git push` has no note, so it counts as another customer.
//
// Every attempt has a note of its own (`customer:rename:<slug>:<commit>`): two requests at the same time never remove
// or overwrite each other's. A note is good for one change, and for as long as the webhook and the cron need.

const KEY_PREFIX = 'customer:rename:'
export const RENAME_NOTE_MS = 2 * 60 * 60 * 1000

/** kv_cache key of the note an attempt leaves on a page; the attempt is the commit it tries to put on `main`. */
const noteKey = (slug: string, attempt: string) => `${KEY_PREFIX}${slug}:${attempt}`

/** SQL condition on `key` for every note of the page `slugSql` (an SQL expression); slugs never hold ':' or ';'. */
const notesOf = (slugSql: string) =>
  `kv_cache.key >= '${KEY_PREFIX}' || ${slugSql} || ':' AND kv_cache.key < '${KEY_PREFIX}' || ${slugSql} || ';'`

interface Note extends CustomerNames {
  attempt: string
}

function parseNote(value: unknown): Note | null {
  if (typeof value !== 'string') return null
  try {
    const note = JSON.parse(value) as Partial<Note>
    const name = (v: unknown) => v === null || typeof v === 'string'
    return name(note.from) && name(note.to) && typeof note.attempt === 'string' ? (note as Note) : null
  } catch {
    return null
  }
}

/** Whether one of the notes (a JSON array of kv_cache values) says that `from` became `to` by a correction. */
export function explains(notes: string | null, { from, to }: CustomerNames): boolean {
  let values: unknown = []
  try {
    values = notes ? JSON.parse(notes) : []
  } catch {}
  return Array.isArray(values) && values.map(parseNote).some((note) => note?.from === from && note.to === to)
}

export interface Statement {
  sql: string
  params: unknown[]
}

export async function saveRename(db: Db, slug: string, names: CustomerNames, attempt: string, now: number) {
  const note: Note = { from: names.from, to: names.to, attempt }
  await db.$client
    .prepare(`INSERT INTO kv_cache (key, value, expires_at) VALUES (?1, ?2, ?3)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`)
    .bind(noteKey(slug, attempt), JSON.stringify(note), now + RENAME_NOTE_MS)
    .run()
}

/** Removes the note of this attempt only. */
export const dropRename = (slug: string, attempt: string): Statement => ({
  sql: 'DELETE FROM kv_cache WHERE key = ?1',
  params: [noteKey(slug, attempt)],
})

/** Removes the notes of these two names: an earlier attempt of the owner may have left one. */
export const dropRenamesOf = (slug: string, { from, to }: CustomerNames): Statement => ({
  sql: `DELETE FROM kv_cache WHERE ${notesOf('?1')}
    AND json_extract(value, '$.from') IS ?2 AND json_extract(value, '$.to') IS ?3`,
  params: [slug, from, to],
})

/** Removes every note of the pages in the JSON array `slugs`. */
export const dropRenames = (slugs: string): Statement => ({
  sql: `DELETE FROM kv_cache WHERE EXISTS (SELECT 1 FROM json_each(?1) s WHERE ${notesOf('s.value')})`,
  params: [slugs],
})

export async function run(db: Db, { sql, params }: Statement) {
  await db.$client
    .prepare(sql)
    .bind(...params)
    .run()
}

/**
 * What the customer about to be written means for a page of the catalog; `written` when the hub has written the page
 * since `seen`, so that the writer that read it before must leave it alone.
 */
export type CustomerState = 'same' | 'renamed' | 'reassigned' | 'written'

/**
 * Compares the customers about to be written with the catalog; pages that are not in it are left out. The name and the
 * notes are read in one statement and as late as possible: the hub writes the name and drops its note in one
 * transaction, so a page shows either the old name with its note or the new name.
 */
export async function compareCustomers(
  db: Db,
  rows: readonly { slug: string; customer: string | null; seen?: number | null }[],
  now: number,
): Promise<Map<string, CustomerState>> {
  if (rows.length === 0) return new Map()
  const { results } = await db.$client
    .prepare(
      `SELECT slug, customer, updated_at,
          (SELECT json_group_array(value) FROM kv_cache WHERE ${notesOf('pages.slug')} AND expires_at > ?2) AS notes
        FROM pages WHERE slug IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(rows.map((row) => row.slug)), now)
    .all<{ slug: string; customer: string | null; updated_at: number | null; notes: string | null }>()
  const next = new Map(rows.map((row) => [row.slug, row]))
  return new Map(
    results.map(({ slug, customer, updated_at, notes }): [string, CustomerState] => {
      const { customer: to = null, seen } = next.get(slug) ?? {}
      if (seen !== undefined && seen !== updated_at) return [slug, 'written']
      if (customer === to) return [slug, 'same']
      return [slug, explains(notes, { from: customer, to }) ? 'renamed' : 'reassigned']
    }),
  )
}

/** A page in the catalog as a commit of the hub finds it before it moves `main`. */
export interface CatalogCustomer {
  customer: string | null
  /** updated_at of the row: the hub's later writes for this commit leave the row alone when somebody wrote it since. */
  seen: number | null
  /** The notes of corrected names on the page, a JSON array of kv_cache values. */
  notes: string | null
}

/** The page in the catalog; undefined when it is not in it. */
export async function catalogCustomer(db: Db, slug: string, now: number): Promise<CatalogCustomer | undefined> {
  const row = await db.$client
    .prepare(
      `SELECT customer, updated_at,
          (SELECT json_group_array(value) FROM kv_cache WHERE ${notesOf('?1')} AND expires_at > ?2) AS notes
        FROM pages WHERE slug = ?1`,
    )
    .bind(slug, now)
    .first<{ customer: string | null; updated_at: number | null; notes: string | null }>()
  return row ? { customer: row.customer, seen: row.updated_at, notes: row.notes } : undefined
}
