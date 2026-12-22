import type { Db } from '@docs-hub/db'
import type { CustomerNames } from '@docs-hub/shared'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'

// A page that goes to another customer loses its access rules, share links and saved data (D-41, D-48); one whose
// customer name is only corrected keeps them. The owner says which it is (customerChange in @docs-hub/shared), and a
// correction is noted in D1 before `main` moves: the push webhook can see the new name before the hub has recorded its
// own commit, and that record can be lost. A change that came in by `git push` has no note, so it counts as another
// customer.

const KEY_PREFIX = 'customer:rename:'
const KEEP_MS = 24 * 60 * 60 * 1000

/** kv_cache key of the customer name that is being corrected on a page. */
export const renameKey = (slug: string) => `${KEY_PREFIX}${slug}`

/** One spelling per pair of names: two notes are equal exactly when both names are. */
const noteOf = ({ from, to }: CustomerNames) => JSON.stringify({ from, to })

export const saveRename = (db: Db, slug: string, names: CustomerNames, now: number) =>
  createD1KvCache(db).put(renameKey(slug), noteOf(names), now + KEEP_MS)

export const forgetRename = (db: Db, slug: string) => createD1KvCache(db).delete(renameKey(slug))

/**
 * What the customer about to be written means for a page of the catalog; `written` when the hub has written the page
 * since `seen`, so that the writer that read it before must leave it alone.
 */
export type CustomerState = 'same' | 'renamed' | 'reassigned' | 'written'

/**
 * Compares the customers about to be written with the catalog; pages that are not in it are left out. The name and the
 * note are read in one statement and as late as possible: recordHubCommit writes the name and drops the note in one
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
      `SELECT slug, customer, updated_at, (SELECT value FROM kv_cache WHERE key = ?2 || slug AND expires_at > ?3) AS note
        FROM pages WHERE slug IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(rows.map((row) => row.slug)), KEY_PREFIX, now)
    .all<{ slug: string; customer: string | null; updated_at: number | null; note: string | null }>()
  const next = new Map(rows.map((row) => [row.slug, row]))
  return new Map(
    results.map(({ slug, customer, updated_at, note }): [string, CustomerState] => {
      const { customer: to = null, seen } = next.get(slug) ?? {}
      if (seen !== undefined && seen !== updated_at) return [slug, 'written']
      if (customer === to) return [slug, 'same']
      return [slug, note === noteOf({ from: customer, to }) ? 'renamed' : 'reassigned']
    }),
  )
}

/** The customer of a page in the catalog; undefined when the page is not in it. */
export async function catalogCustomer(db: Db, slug: string): Promise<string | null | undefined> {
  const row = await db.$client
    .prepare('SELECT customer FROM pages WHERE slug = ?1')
    .bind(slug)
    .first<{ customer: string | null }>()
  return row?.customer
}
