import { type Db, eq, kvCache, or, pages, pageVersions, sql, type VersionSource } from '@docs-hub/db'
import {
  type CustomerNames,
  excludedNames,
  type PageMeta,
  PageMetaSchema,
  SYNC_RESET_PREFIX,
  viFold,
} from '@docs-hub/shared'
import { BACKUP_PAGE_PREFIX } from '../backup/snapshots.ts'
import { commitOrigin, hubCommitSlug } from '../content/commit-message.ts'
import { type ContentRepo, ContentRepoError, type PageDir } from './content-repo.ts'
import {
  type CustomerState,
  compareCustomers,
  dropRenames,
  dropRenamesWritten,
  handledNotes,
  notesAfter,
  type Statement,
  slugOfNote,
} from './customer.ts'
import {
  type CatalogExclusions,
  dropEmptyLists,
  heldExclusions,
  LACKS_LIST,
  takeOverExclusions,
} from './sync-exclude.ts'

// Brings the D1 catalog in line with the tip of docs-hub-content (docs/ARCHITECTURE.md §4.4, D-48). The push webhook
// runs it now; the 15-minute cron (T2.5) runs the same function. It always reads HEAD instead of trusting a webhook
// payload, so a late, repeated or lost delivery can never move the catalog back to an older commit for long.
//
// CPU (10 ms per request): one D1 read batch, then one write batch with a fixed number of statements whatever the
// number of pages (rows travel as one JSON parameter read by json_each). The writes are plain SQL on the D1 binding:
// the query builder's per-statement cost dominated the first measurement (D-48).

/**
 * kv_cache key of the last commit whose pages were all processed (never expires, D-41). The version at the end, here and
 * below, goes up whenever page.json gets a field: a hub that did not know it has called such a page.json invalid, and
 * this one must read it again.
 */
export const CONTENT_HEAD_KEY = 'catalog:content-head:2'
/**
 * kv_cache key of the folders whose page.json was invalid, as { slug: treeSha }. They are skipped until their folder
 * changes, so invalid pages that sort first can never hold back the others or the head pointer (D-48).
 */
export const INVALID_TREES_KEY = 'catalog:invalid-trees:2'
/**
 * page.json reads per run. CPU, not the 50 subrequests, sets it: 20 pages measured about 9 ms, 10 pages leave room
 * (D-48). Pages beyond it wait for the next push or the cron.
 */
export const MAX_PAGES_PER_RUN = 10
export const MAX_VERSION_MESSAGE_CHARS = 1000

export interface ReconcileResult {
  commit: string
  /** HEAD equals the last fully processed commit: nothing was listed or written. */
  upToDate: boolean
  /** Pages added or changed in the catalog. */
  updated: string[]
  /** Pages whose folder is gone: catalog row deleted, access reset (D-41). */
  removed: string[]
  /**
   * Updated pages that went to another customer: access reset like a removal, the slug now holds another client's page.
   * A name the owner only corrected in the hub (catalog/customer.ts) is not among them.
   */
  reassigned: string[]
  /** Changed pages whose page.json is missing or invalid; their catalog rows stay as they were. */
  invalid: string[]
  /** Changed pages skipped because the same folder tree was already found invalid. */
  skipped: string[]
  /** Changed pages left for the next run; the head pointer only moves once none remain. */
  remaining: number
}

export interface ReconcileOptions {
  db: Db
  repo: ContentRepo
  now?: () => number
  maxPages?: number
}

/** Accent-folded text the catalog search runs on (D-23). */
export function pageSearchText(slug: string, meta: PageMeta): string {
  const parts = [meta.title, meta.summary, meta.project, meta.customer, meta.appliesTo, ...meta.tags, slug]
  return viFold(parts.filter((part) => part !== undefined && part !== '').join(' '))
}

/** The page.json text as checked metadata; null when it is missing or invalid. */
export function parsePageMeta(text: string | null): PageMeta | null {
  if (text === null) return null
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = PageMetaSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

const bySlug = (a: PageDir, b: PageDir) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)

/** One catalog row as the JSON object the upsert statements read with json_extract. */
function catalogRow(dir: PageDir, meta: PageMeta, source: VersionSource) {
  return {
    slug: dir.slug,
    treeSha: dir.treeSha,
    source,
    title: meta.title,
    type: meta.type,
    project: meta.project,
    customer: meta.customer ?? null,
    status: meta.status,
    summary: meta.summary ?? null,
    tags: meta.tags,
    appliesTo: meta.appliesTo ?? null,
    verifiedAt: meta.verifiedAt ?? null,
    searchText: pageSearchText(dir.slug, meta),
    entry: meta.entry,
    spa: meta.spa,
    sync: meta.sync,
    excluded: excludedNames(meta.syncExclude),
  }
}

// The write statements run on the D1 binding: Drizzle 0.45 cannot put a parameterised raw `db.run()` in a batch.
// Column names are those of packages/db/src/schema.ts; reconcile.test.ts reads every one back through Drizzle.

/**
 * The newest version of the row's page, when it already holds this content and a deploy report (lib/deploy-report.ts)
 * or the hub's own publish recorded it before this run. It stays the version of the content even though HEAD may be
 * another commit by now: a second row would wait for a deploy result that went to the first one.
 */
const RECORDED_VERSION = `SELECT v.id FROM page_versions v
  WHERE v.id = (SELECT max(id) FROM page_versions WHERE slug = json_extract(j.value, '$.slug'))
    AND v.tree_sha = json_extract(j.value, '$.treeSha') AND (v.deploy_status <> 'pending' OR v.source IN ('hub', 'app-build'))`

/** Adds a pending version per row; one already recorded for the commit keeps its source and deploy status. */
const upsertVersions = (commit: string, message: string, rows: string): Statement => ({
  sql: `INSERT INTO page_versions (slug, commit_sha, tree_sha, message, source, deploy_status)
    SELECT json_extract(j.value, '$.slug'), ?1, json_extract(j.value, '$.treeSha'), ?2,
      json_extract(j.value, '$.source'), 'pending'
    FROM json_each(?3) AS j WHERE NOT EXISTS (${RECORDED_VERSION})
    ON CONFLICT (slug, commit_sha) DO UPDATE SET tree_sha = excluded.tree_sha`,
  params: [commit, message.slice(0, MAX_VERSION_MESSAGE_CHARS), rows],
})

/**
 * Writes the catalog rows, each pointing at its version. A row with `seen` (the updated_at a run read) is skipped when
 * the hub has written the page since: the run's HEAD is older than that commit. The WHERE clause is needed anyway by
 * SQLite's upsert-from-select rule.
 */
const upsertPages = (commit: string, at: number, rows: string): Statement => ({
  sql: `INSERT INTO pages (slug, title, type, project, customer, status, summary, tags, applies_to, verified_at,
      search_text, entry, spa, sync, current_version_id, updated_at)
    SELECT json_extract(j.value, '$.slug'), json_extract(j.value, '$.title'), json_extract(j.value, '$.type'),
      json_extract(j.value, '$.project'), json_extract(j.value, '$.customer'), json_extract(j.value, '$.status'),
      json_extract(j.value, '$.summary'), json_extract(j.value, '$.tags'), json_extract(j.value, '$.appliesTo'),
      json_extract(j.value, '$.verifiedAt'), json_extract(j.value, '$.searchText'), json_extract(j.value, '$.entry'),
      json_extract(j.value, '$.spa'), json_extract(j.value, '$.sync'),
      coalesce((${RECORDED_VERSION}),
        (SELECT v.id FROM page_versions v WHERE v.slug = json_extract(j.value, '$.slug') AND v.commit_sha = ?1)),
      ?2
    FROM json_each(?3) AS j
    WHERE json_type(j.value, '$.seen') IS NULL
      OR (SELECT p.updated_at FROM pages p WHERE p.slug = json_extract(j.value, '$.slug')) IS json_extract(j.value, '$.seen')
    ON CONFLICT (slug) DO UPDATE SET title = excluded.title, type = excluded.type, project = excluded.project,
      customer = excluded.customer, status = excluded.status, summary = excluded.summary, tags = excluded.tags,
      applies_to = excluded.applies_to, verified_at = excluded.verified_at, search_text = excluded.search_text,
      entry = excluded.entry, spa = excluded.spa, sync = excluded.sync,
      current_version_id = excluded.current_version_id, updated_at = excluded.updated_at`,
  params: [commit, at, rows],
})

/** Deletes the rows of `{ slug, seen }`, unless the hub has written them since the run read them. */
const deletePages = (rows: string): Statement => ({
  sql: `DELETE FROM pages WHERE EXISTS (SELECT 1 FROM json_each(?1) j
    WHERE json_extract(j.value, '$.slug') = pages.slug AND json_extract(j.value, '$.seen') IS pages.updated_at)`,
  params: [rows],
})

/**
 * D-41: removing a page resets everything keyed by its slug, so a page that later reuses the slug inherits no access.
 * No page_access row means private with cred_version 1, so a new row starts at 2 and an existing one counts up:
 * access cookies carry the old cred_version and stop working. Versions and the access log are kept. A page that is
 * still in the catalog (its customer changed) stays `gone`: only the owner puts it back (D-55).
 *
 * The browsers that opened the page still hold its data. The marker tells them that it is the earlier page's: it grows
 * with every reset, also when nothing was uploaded in between. Not below the snapshot ids, so that it still grows when
 * somebody has emptied the cache table.
 */
const resetAccess = (at: number, slugs: string): Statement[] => [
  {
    sql: `INSERT INTO page_access (slug, visibility, cred_version, updated_at)
      SELECT value, 'private', 2, ?2 FROM json_each(?1) WHERE true
      ON CONFLICT (slug) DO UPDATE SET visibility = CASE WHEN page_access.visibility = 'gone'
          AND page_access.slug IN (SELECT slug FROM pages) THEN 'gone' ELSE 'private' END, password_hash = NULL, password_salt = NULL,
        cred_version = page_access.cred_version + 1, updated_at = excluded.updated_at`,
    params: [slugs, at],
  },
  {
    sql: `UPDATE share_links SET revoked_at = ?2
      WHERE revoked_at IS NULL AND slug IN (SELECT value FROM json_each(?1))`,
    params: [slugs, at],
  },
  {
    sql: `INSERT INTO kv_cache (key, value, expires_at)
      SELECT '${SYNC_RESET_PREFIX}' || value,
        max(coalesce((SELECT max(id) FROM sync_snapshots), 0), 1), NULL
      FROM json_each(?1) WHERE true
      ON CONFLICT (key) DO UPDATE SET value = max(excluded.value + 0, kv_cache.value + 1), expires_at = NULL`,
    params: [slugs],
  },
  {
    sql: `DELETE FROM sync_chunks WHERE snapshot_id IN
      (SELECT id FROM sync_snapshots WHERE slug IN (SELECT value FROM json_each(?1)))`,
    params: [slugs],
  },
  { sql: 'DELETE FROM sync_snapshots WHERE slug IN (SELECT value FROM json_each(?1))', params: [slugs] },
  {
    sql: `DELETE FROM kv_cache WHERE key IN (SELECT '${BACKUP_PAGE_PREFIX}' || value FROM json_each(?1))`,
    params: [slugs],
  },
]

const saveKey = (key: string, value: string): Statement => ({
  sql: `INSERT INTO kv_cache (key, value, expires_at) VALUES (?1, ?2, NULL)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = NULL`,
  params: [key, value],
})

/**
 * Saves the head pointer, first in the batch, only when every row of the run (JSON array of { slug, seen }) is still
 * as the run read it, so that the upsert and the delete after it write them all. A row that the hub wrote in between
 * is skipped by them, and the next run must look at that page again.
 */
const saveHeadIfAllWritten = (head: string, rows: string): Statement => ({
  sql: `INSERT INTO kv_cache (key, value, expires_at) SELECT ?1, ?2, NULL
    WHERE NOT EXISTS (SELECT 1 FROM json_each(?3) j WHERE json_type(j.value, '$.seen') IS NOT NULL
      AND (SELECT p.updated_at FROM pages p WHERE p.slug = json_extract(j.value, '$.slug')) IS NOT json_extract(j.value, '$.seen'))
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = NULL`,
  params: [CONTENT_HEAD_KEY, head, rows],
})

const deleteKeys = (keys: string[]): Statement => ({
  sql: 'DELETE FROM kv_cache WHERE key IN (SELECT value FROM json_each(?1))',
  params: [JSON.stringify(keys)],
})

/** Runs the statements as one batch: one D1 transaction, one query against the per-invocation limit. */
async function runBatch(db: Db, statements: Statement[]): Promise<D1Result[]> {
  const d1 = db.$client
  return d1.batch(statements.map((statement) => d1.prepare(statement.sql).bind(...statement.params)))
}

export interface CustomerWrite {
  slug: string
  /** The customer before and the one of the commit that is on `main` now. */
  names: CustomerNames
  /** updated_at of the catalog row before `main` moved: a row written since then is left alone. */
  seen: number | null
  /** The page changes hands: reset its access and delete its saved data. */
  reset: boolean
  /** The commit, whose note of a corrected name goes. */
  attempt: string
}

/**
 * The hub's first write after it moved `main` for another customer, before it reads anything from GitHub again (or
 * before it moves `main`, for a page given away that `main` would not tell a run about): the customer, the reset of a
 * page that changes hands and the notes, in one transaction. The version and the rest of the row follow in
 * recordHubCommit; until then the row points at no version and the next run reads every page again, so that it
 * compares this one with HEAD whatever tree HEAD has. Returns whether the row was written (false when the page is not
 * in the catalog or somebody wrote it since `seen`); the reset happens either way.
 */
export async function recordCustomer(db: Db, write: CustomerWrite, now: number): Promise<boolean> {
  const { slug, names, seen, reset, attempt } = write
  const [updated] = await runBatch(db, [
    {
      sql: `UPDATE pages SET customer = ?2, current_version_id = NULL, updated_at = ?3
        WHERE slug = ?1 AND updated_at IS ?4`,
      params: [slug, names.to, now, seen],
    },
    ...(reset ? resetAccess(now, JSON.stringify([slug])) : []),
    ...notesAfter(slug, names, attempt, reset, now),
    deleteKeys([CONTENT_HEAD_KEY]),
  ])
  return (updated?.meta.changes ?? 0) > 0
}

export interface HubCommit {
  slug: string
  commit: string
  /** Tree SHA of `pages/<slug>` at `commit`. */
  treeSha: string
  message: string
  meta: PageMeta
  /** The commit made the page: whatever the catalog still holds under its slug belongs to an earlier page. */
  created: boolean
  /** The page folder is new, also when its slug is one that the catalog knows: the list of an earlier page is not its. */
  isNewFolder?: boolean
  /** The owner gave the page to another customer: what the one before left goes, whatever the catalog says by now. */
  transferred?: boolean
  /** The change of customer the commit made, if any: its notes go once the catalog holds the new name. */
  names?: CustomerNames
  /**
   * updated_at of the catalog row before `main` moved (or as recordCustomer wrote it): a row that somebody wrote since
   * then holds a newer commit and stays. Undefined writes in any case.
   */
  seen?: number | null
}

/**
 * Puts a commit the hub just made into the catalog, so the page shows its new version before the push webhook arrives
 * (T4.2). The webhook or cron then finds the same tree and adds nothing; if this write is lost, they do it themselves.
 */
export async function recordHubCommit(db: Db, change: HubCommit, now: number): Promise<{ reset: boolean }> {
  const { slug, commit, treeSha, message, meta, created, transferred = false, seen, names = null } = change
  const isNewFolder = change.isNewFolder ?? created
  const source = commitOrigin(slug, message).source ?? 'hub'
  const row = { ...catalogRow({ slug, treeSha }, meta, source), ...(seen !== undefined && { seen }) }
  const json = JSON.stringify([row])
  // The same rule as below (D-41, D-48): a slug that changes hands never keeps the access of the page before it. A row
  // written by a newer commit meanwhile is left as it is, but the owner's word about this one still counts.
  const state = (await compareCustomers(db, [row], now)).get(slug)
  const held = isNewFolder ? new Map() : await heldExclusions(db, [slug])
  const reset = transferred || (state !== undefined && (state === 'reassigned' || (state !== 'written' && created)))
  await runBatch(db, [
    upsertVersions(commit, message, json),
    upsertPages(commit, now, json),
    ...(reset ? resetAccess(now, JSON.stringify([slug])) : []),
    ...(await takeOverExclusions([row], held)),
    // Without the pointer the next webhook or cron compares every page with HEAD again: a write lost or skipped here
    // gets repaired.
    deleteKeys([CONTENT_HEAD_KEY]),
    ...notesAfter(slug, names, commit, reset, now),
  ])
  return { reset }
}

function parseInvalidTrees(value: string | undefined): Record<string, string> {
  if (value === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

export async function reconcileCatalog(options: ReconcileOptions): Promise<ReconcileResult> {
  const { db, repo } = options
  const now = options.now ?? (() => Date.now())
  const maxPages = options.maxPages ?? MAX_PAGES_PER_RUN

  // The catalog is read before HEAD: a page the hub publishes in between is then in the listing but not in `known`.
  // The other way round it would look like a page that main does not have, and be removed.
  // The `done` notes are read before HEAD too: one written by then belongs to a commit that HEAD holds already.
  const [keys, invalidTrees, known] = await db.batch([
    db
      .select({ key: kvCache.key, value: kvCache.value })
      .from(kvCache)
      .where(or(eq(kvCache.key, CONTENT_HEAD_KEY), handledNotes)),
    db.select({ value: kvCache.value }).from(kvCache).where(eq(kvCache.key, INVALID_TREES_KEY)),
    // The tree SHA each catalog row was built from; null when the row has no version yet. updated_at tells whether the
    // hub has written a row by the time this run writes it.
    db
      .select({
        slug: pages.slug,
        customer: pages.customer,
        treeSha: pageVersions.treeSha,
        updatedAt: pages.updatedAt,
        lacksList: sql<number>`${sql.raw(LACKS_LIST)}`,
      })
      .from(pages)
      .leftJoin(pageVersions, eq(pageVersions.id, pages.currentVersionId)),
  ])
  const pointer = keys.find((row) => row.key === CONTENT_HEAD_KEY)
  const handled = keys.filter((row) => row !== pointer).map((row) => row.key)
  const head = await repo.head()
  if (pointer?.value === head.sha) {
    const nothing = { updated: [], removed: [], reassigned: [], invalid: [], skipped: [], remaining: 0 }
    return { commit: head.sha, upToDate: true, ...nothing }
  }

  const dirs = await repo.listPageDirs(head.sha)
  const catalog = new Map(known.map((row) => [row.slug, row.treeSha]))
  const customers = new Map(known.map((row) => [row.slug, row.customer]))
  const seen = new Map(known.map((row) => [row.slug, row.updatedAt?.getTime() ?? null]))
  // A listing with no page folder (only stray files left in pages/) would wipe the catalog and every page's access:
  // refuse it like a missing pages/ folder. Removing pages one push at a time still works.
  if (dirs.length === 0 && catalog.size > 0) {
    throw new ContentRepoError(`pages/ has no page folder at ${head.sha.slice(0, 7)}; refusing to remove every page`)
  }
  const knownInvalid = parseInvalidTrees(invalidTrees[0]?.value)
  const present = new Set(dirs.map((dir) => dir.slug))
  // Also a page that does not sync because the row of its list is gone (sync-exclude.ts): only page.json has the names.
  const lacksList = new Set(known.filter((row) => row.lacksList).map((row) => row.slug))
  const changed = dirs.filter((dir) => catalog.get(dir.slug) !== dir.treeSha || lacksList.has(dir.slug)).sort(bySlug)
  const skipped = changed.filter((dir) => knownInvalid[dir.slug] === dir.treeSha)
  const pending = changed.filter((dir) => knownInvalid[dir.slug] !== dir.treeSha)
  const batch = pending.slice(0, maxPages)
  const gone = [...catalog.keys()].filter((slug) => !present.has(slug)).sort()

  const texts = await Promise.all(batch.map((dir) => repo.readPageJson(head.sha, dir.slug)))
  const rows: (ReturnType<typeof catalogRow> & { seen: number | null })[] = []
  const repairs: (CatalogExclusions & { seen: number | null })[] = []
  const invalid: string[] = []
  // Still-invalid folders stay remembered; a folder that changed, was fixed or is gone drops out.
  const nextInvalid: Record<string, string> = {}
  for (const dir of skipped) nextInvalid[dir.slug] = dir.treeSha
  // Other pages that changed since the last run came with someone's push, even when HEAD is a commit of the hub.
  const hubSlug = hubCommitSlug(head.message)
  for (const [index, dir] of batch.entries()) {
    const meta = parsePageMeta(texts[index] ?? null)
    if (meta && catalog.get(dir.slug) === dir.treeSha) {
      const excluded = excludedNames(meta.syncExclude)
      repairs.push({ ...dir, sync: meta.sync, excluded, isRepair: true, seen: seen.get(dir.slug) ?? null })
    } else if (meta) {
      const source = dir.slug === hubSlug ? commitOrigin(dir.slug, head.message).source : null
      rows.push({ ...catalogRow(dir, meta, source ?? 'push'), seen: seen.get(dir.slug) ?? null })
    } else {
      invalid.push(dir.slug)
      nextInvalid[dir.slug] = dir.treeSha
      console.warn(`Catalog: page.json of "${dir.slug}" is missing or invalid at ${head.sha.slice(0, 7)}`)
    }
  }

  // A folder deleted and re-created for another client before any run saw the deletion (same push, failed delivery,
  // desktop git) looks like an edit: a changed customer resets access as a removal would (D-41, D-48), unless the owner
  // only corrected the name in the hub. That is read again just before the write (catalog/customer.ts), together with
  // whether the hub has written a page meanwhile: then its commit is newer than this run's HEAD and the run leaves it.
  const at = now()
  const otherCustomer = rows.filter((row) => customers.has(row.slug) && customers.get(row.slug) !== row.customer)
  const goneRows = gone.map((slug) => ({ slug, customer: null, seen: seen.get(slug) ?? null }))
  // Every row: one the hub wrote meanwhile is skipped, and then this HEAD is not done with yet.
  const states = await compareCustomers(db, [...rows, ...goneRows], at)
  const slugsThat = (state: CustomerState) =>
    otherCustomer.map((row) => row.slug).filter((slug) => states.get(slug) === state)
  const reassigned = slugsThat('reassigned')
  const renamed = slugsThat('renamed')
  const removed = gone.filter((slug) => states.get(slug) !== 'written')
  const written = [...states.values()].includes('written')

  const remaining = pending.length - batch.length
  const statements: Statement[] = []
  // The hub may have written only the customer of a page so far (recordCustomer), or write a row in the time between
  // the comparison and this batch: the next run looks at it again.
  if (remaining === 0 && !written) {
    statements.push(saveHeadIfAllWritten(head.sha, JSON.stringify([...rows, ...repairs, ...goneRows])))
  }
  if (rows.length > 0) {
    const json = JSON.stringify(rows)
    statements.push(upsertVersions(head.sha, head.message, json), upsertPages(head.sha, at, json))
  }
  if (removed.length > 0) {
    statements.push(deletePages(JSON.stringify(goneRows)), dropEmptyLists(JSON.stringify(removed)))
  }
  const reset = [...removed, ...reassigned]
  if (reset.length > 0) statements.push(...resetAccess(at, JSON.stringify(reset)))
  const lists = [...rows, ...repairs]
  if (lists.length > 0) {
    // Also what a removed page has left: a push that brings it back may have forgotten the names. A page made anew in the
    // hub gets its own list from recordHubCommit, also when this run comes first.
    const held = await heldExclusions(
      db,
      lists.map((row) => row.slug),
      true,
    )
    statements.push(...(await takeOverExclusions(lists, held)))
  }
  // A note is good for one change, and none outlives a page that changed hands or went. A corrected name keeps its
  // note while the row does not hold it (another run wrote an older one in between).
  if (reset.length > 0) statements.push(dropRenames(JSON.stringify(reset)))
  const corrected = rows.filter((row) => renamed.includes(row.slug)).map(({ slug, customer }) => ({ slug, customer }))
  if (corrected.length > 0) statements.push(dropRenamesWritten(JSON.stringify(corrected)))
  // A push took the page back to the customer the catalog holds: the reset that a `done` note stands for is history,
  // and the note must not explain the next push.
  const unchanged = new Set(rows.filter((row) => states.get(row.slug) === 'same').map((row) => row.slug))
  const history = handled.filter((key) => unchanged.has(slugOfNote(key)))
  if (history.length > 0) statements.push(deleteKeys(history))
  const invalidJson = JSON.stringify(nextInvalid)
  if (invalidJson !== JSON.stringify(knownInvalid)) statements.push(saveKey(INVALID_TREES_KEY, invalidJson))
  if (statements.length > 0) await runBatch(db, statements)

  return {
    commit: head.sha,
    upToDate: false,
    updated: rows.map((row) => row.slug),
    removed,
    reassigned,
    invalid,
    skipped: skipped.map((dir) => dir.slug),
    remaining,
  }
}
