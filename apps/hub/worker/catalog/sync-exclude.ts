import type { Db } from '@docs-hub/db'
import { excludeFingerprint, keptExclusions, SYNC_EXCLUDE_PREFIX } from '@docs-hub/shared'
import type { Statement } from './customer.ts'

// `syncExclude` of page.json names browser data of a page that is never uploaded (docs/ARCHITECTURE.md §4.6). The hub
// notes the list that is in force. A version that syncs takes no name off it (keptExclusions), whatever way a new
// page.json comes in. The hub writes the names that stay into page.json itself (content/commit-page.ts); a `git push`
// can leave them out: then the deployed page goes by a shorter list than the hub, and the gate refuses to sync it.
//
// A new name also deletes the snapshots of the page: they were made without it, so they still hold what it stands for.
// The devices send the rest again. What the cron has already committed to the backup repo stays there: in `latest`
// until the next backup of the page, in the history for ever.
//
// A page that is removed leaves its list behind, one row per slug: devices still hold what the names stand for, and an
// older version that is restored later does not know them, nor may a push that brings the page back. Only a page that is
// made anew in the hub starts with its own list, which replaces the row.
//
// Every page that syncs has a row, also with an empty list: the gate syncs no page without one (excludeOf in sync-store.ts
// of @docs-hub/gate), so an emptied kv_cache never lets an old page upload what has been excluded since. The next run of
// the catalog that finds a new HEAD, or no pointer to the last one, writes the rows again (reconcile.ts).

export interface HeldExclusions {
  /** excludedNames() of the list in force; null without a note that can be read (ExclusionChange.held). */
  names: string[] | null
  /** There are complete snapshots of the page's data. */
  copies: boolean
}

/**
 * What the hub holds for these pages. Those that are not in the catalog are left out, unless `alsoRemoved`: then the
 * list that a removed page has left counts.
 */
export async function heldExclusions(
  db: Db,
  slugs: string[],
  alsoRemoved = false,
): Promise<Map<string, HeldExclusions>> {
  const { results } = await db.$client
    .prepare(
      `SELECT j.value AS slug, (SELECT iif(json_valid(k.value), k.value ->> '$.names', NULL) FROM kv_cache k
            WHERE k.key = '${SYNC_EXCLUDE_PREFIX}' || j.value) AS names,
          EXISTS (SELECT 1 FROM sync_snapshots s WHERE s.slug = j.value AND s.completed_at IS NOT NULL) AS copies
        FROM json_each(?1) j WHERE ?2 OR EXISTS (SELECT 1 FROM pages p WHERE p.slug = j.value)`,
    )
    .bind(JSON.stringify(slugs), alsoRemoved ? 1 : 0)
    .all<{ slug: string; names: string | null; copies: number }>()
  return new Map(
    results.map(({ slug, names, copies }) => [
      slug,
      { names: names ? (JSON.parse(names) as string[]) : null, copies: copies === 1 },
    ]),
  )
}

/** 1 for a row of `pages` that syncs, but not at the moment: the gate finds no fingerprint for it. */
export const LACKS_LIST = `pages.sync = 1 AND (SELECT iif(json_valid(k.value), k.value ->> '$.fingerprint', NULL)
  FROM kv_cache k WHERE k.key = '${SYNC_EXCLUDE_PREFIX}' || pages.slug) IS NULL`

/** For pages that are removed (JSON array of slugs): their lists stay, but one without a name has nothing to say. */
export const dropEmptyLists = (slugs: string): Statement => ({
  sql: `DELETE FROM kv_cache WHERE key IN (SELECT '${SYNC_EXCLUDE_PREFIX}' || j.value FROM json_each(?1) j)
    AND coalesce(iif(json_valid(value), json_array_length(value, '$.names'), 0), 0) = 0`,
  params: [slugs],
})

export interface CatalogExclusions {
  slug: string
  /** Tree of the version the list comes from. */
  treeSha: string
  sync: boolean
  /** excludedNames() of its page.json. */
  excluded: string[]
  /**
   * The catalog has this very version already, and only the row is gone. Its names were taken over with the version, and
   * without the row the gate has stored nothing since: the snapshots hold none of what they stand for, and stay.
   */
  isRepair?: boolean
}

/** The pages of `?1` whose list is the one of the version that the catalog shows, and not of an older or newer one. */
const SHOWN = `json_each(?1) AS j JOIN pages p ON p.slug = json_extract(j.value, '$.slug')
  JOIN page_versions v ON v.id = p.current_version_id AND v.tree_sha = json_extract(j.value, '$.treeSha')`

/** Those with a name on the list that was not there before. A list that only got shorter leaves nothing to delete. */
const GREW = `SELECT p.slug FROM ${SHOWN} WHERE json_extract(j.value, '$.isRepair') IS NOT 1 AND EXISTS (
  SELECT n.value FROM json_each(j.value, '$.list.names') AS n
  EXCEPT SELECT o.value FROM kv_cache k, json_each(iif(json_valid(k.value), k.value, '{}'), '$.names') AS o
    WHERE k.key = '${SYNC_EXCLUDE_PREFIX}' || p.slug)`

/**
 * Statements for the batch that writes the catalog rows of these pages, to run after them. `held` is read after the
 * `updated_at` that guards the rows (`seen`): when somebody changes a list in between, the row is skipped, and its list
 * with it. SHOWN looks at the tree only, so one case is left: a removed page that is made anew in the hub in that moment
 * gets the list of the removed one back, and does not sync until its names are written. A snapshot goes even while the
 * cron is copying it to the backup repo: the copy then finds nothing and stops before its commit (backup/run.ts).
 */
export async function takeOverExclusions(
  pages: CatalogExclusions[],
  held: ReadonlyMap<string, HeldExclusions>,
): Promise<Statement[]> {
  const lists = JSON.stringify(
    await Promise.all(
      pages.map(async ({ slug, treeSha, sync, excluded, isRepair }) => {
        const missing = keptExclusions(held.get(slug)?.names ?? [], { sync, names: excluded })
        const names = [...excluded, ...missing].sort()
        const list = { names, fingerprint: await excludeFingerprint(names), ...(missing.length > 0 && { missing }) }
        return { slug, treeSha, sync, list, isRepair }
      }),
    ),
  )
  const params = [lists]
  const remember = {
    sql: `INSERT INTO kv_cache (key, value, expires_at)
      SELECT '${SYNC_EXCLUDE_PREFIX}' || p.slug, json_extract(j.value, '$.list'), NULL FROM ${SHOWN}
      WHERE json_extract(j.value, '$.sync') OR json_array_length(j.value, '$.list.names') > 0
        OR EXISTS (SELECT 1 FROM kv_cache k WHERE k.key = '${SYNC_EXCLUDE_PREFIX}' || p.slug)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = NULL`,
    params,
  }
  if (pages.every(({ excluded }) => excluded.length === 0)) return [remember]
  return [
    {
      sql: `DELETE FROM sync_chunks WHERE snapshot_id IN (SELECT id FROM sync_snapshots WHERE slug IN (${GREW}))`,
      params,
    },
    { sql: `DELETE FROM sync_snapshots WHERE slug IN (${GREW})`, params },
    remember,
  ]
}
