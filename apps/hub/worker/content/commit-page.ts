import { waitUntil } from 'cloudflare:workers'
import type { Db } from '@docs-hub/db'
import {
  type AccessReset,
  type CustomerChange,
  type CustomerNames,
  changeExclusions,
  excludedNames,
  fitsExclusionLimits,
  namesWithout,
  type PageMeta,
  withExclusions,
} from '@docs-hub/shared'
import {
  type CatalogCustomer,
  catalogCustomer,
  dropRename,
  dropRenamesTo,
  explains,
  run,
  saveRename,
} from '../catalog/customer.ts'
import { parsePageMeta, recordCustomer, recordHubCommit } from '../catalog/reconcile.ts'
import { type HeldExclusions, heldExclusions } from '../catalog/sync-exclude.ts'
import { GitHubApiError, GitHubBusyError } from '../github/errors.ts'
import { ContentError, markAccessReset } from './errors.ts'
import type { PageFolder, PageRepo, TreeEntry } from './page-repo.ts'

// The one way the hub changes docs-hub-content (T4.2, T4.5, T4.6): a commit on top of `main` that replaces paths under
// `pages/<slug>` and moves `main` forward without force. Until `main` moves, nothing anyone can see has changed.

/** Commits are rebuilt on the new HEAD this many times when `main` moves meanwhile (about 5 GitHub calls each). */
export const MAX_COMMIT_ROUNDS = 3

const SCHEMA_PATH = '../../schema/page.schema.json'
const DEFAULT_ENTRY = 'index.html'

export interface PageChange {
  slug: string
  message: string
  /** Metadata of the page after the commit, for the catalog; names that stay on `syncExclude` are added to it. */
  meta: PageMeta
  /** What another customer in `meta` means; undefined when the request does not say. */
  customerChange: CustomerChange | undefined
  /** The two names the owner answered for, when the request says; another pair is asked about again. */
  customer?: CustomerNames | undefined
  /** New names on `syncExclude` for which the owner agreed that the copies of the page's data are deleted. */
  deleteCopiesFor?: string[] | undefined
  /** `meta` is of an older version, which does not know the later names of `syncExclude` (ExclusionChange). */
  isRestore?: boolean
  /** Throws when the page must not be changed as it is now; runs again on every new HEAD. */
  check(current: PageFolder | null): void
  /**
   * The tree entries to put over the root tree, all under `pages/<slug>`; built after the first check, and again when a
   * later round finds other names that stay on `syncExclude`. `meta` is the metadata with those names, `before` the
   * page.json of now, null when there is none that can be read.
   */
  entries(current: PageFolder | null, tip: string, before: PageMeta | null, meta: PageMeta): Promise<TreeEntry[]>
}

/** page.json as the content repo writes it: 2 spaces, a final newline and only the fields that are set. */
export function pageJson(meta: PageMeta): string {
  const { title, type, project, customer, status, summary, tags, appliesTo, verifiedAt, spa, sync } = meta
  const entry = meta.entry === DEFAULT_ENTRY ? undefined : meta.entry
  const syncExclude = excludedNames(meta.syncExclude).length > 0 ? meta.syncExclude : undefined
  const about = { title, type, project, customer, status, summary, tags, appliesTo, verifiedAt }
  const fields = { ...about, entry, spa, sync, syncExclude }
  const set = Object.entries(fields).filter(([, value]) => value !== undefined && value !== '')
  return `${JSON.stringify({ $schema: SCHEMA_PATH, ...Object.fromEntries(set) }, null, 2)}\n`
}

export const pageJsonEntry = (slug: string, meta: PageMeta): TreeEntry => ({
  path: `pages/${slug}/page.json`,
  mode: '100644',
  type: 'blob',
  content: pageJson(meta),
})

export interface Committed {
  /** The commit the page is now at. */
  commit: string
  /** Set when the page changed hands: whether its access and saved data are reset already (CommitResponse). */
  accessReset?: AccessReset
  /** Names that stay on `syncExclude` although the request left them out. */
  keptExclusions?: string[]
}

/** Another customer and what the hub does about it once `main` has moved. */
interface CustomerMove {
  names: CustomerNames
  /** The page changes hands: a transfer, or a correction on top of a push that gave the page to somebody else. */
  reset: boolean
  /**
   * Reset before `main` moves: `main` will not tell a later run that the page changed hands, so the reset must not wait
   * for writes after the move that may never happen. `created`: what is reset belongs to a page that `main` no longer
   * has. `given`: the page that `main` has already names the new customer, and the owner gives it away.
   */
  early?: 'created' | 'given'
}

/**
 * Commits the change and shows it in the catalog. `keepAlive` keeps the Worker running for the work it gets, also when
 * the client has gone (`waitUntil`, up to 30 seconds).
 */
export async function commitPage(
  db: Db,
  repo: PageRepo,
  change: PageChange,
  now: number,
  keepAlive: (work: Promise<unknown>) => void = waitUntil,
): Promise<Committed> {
  const { slug, message } = change
  let entries: TreeEntry[] | undefined
  /** The names added to `syncExclude` of `change` in `entries`. */
  let entriesKeep = ''
  /** The names of the first round: an answer is for them only. */
  let asked: CustomerNames | null | undefined
  const heads = new Set<string>()
  /** The reset done before `main` moved, with updated_at of the row as it left it. */
  let early: { kind: 'created' | 'given'; seen: number | null } | undefined
  try {
    for (let round = 0; round < MAX_COMMIT_ROUNDS; round++) {
      const tip = await repo.tip()
      heads.add(tip.commit)
      const current = await repo.pageFolder(tip.commit, slug)
      change.check(current)
      const before = current && parsePageMeta(await repo.readPageJson(tip.commit, slug))
      const catalog = await catalogCustomer(db, slug, now)
      const names = current && customerNames(change, before, catalog)
      asked = asked === undefined ? names : asked
      if (names) checkAnswer(change, names, asked)
      const move = customerMove(change, current === null, names, asked, catalog)
      // A page made anew has only its own list, unless it comes back.
      const { isRestore } = change
      const held = current || isRestore ? (await heldExclusions(db, [slug], isRestore)).get(slug) : undefined
      const { meta, kept, added } = exclusionsAfter(change, before, held)
      // The copies of a page that changes hands go in any case.
      if (held?.copies && !move?.reset && namesWithout(added, change.deleteCopiesFor ?? []).length > 0) {
        throw new ContentError('copies_deletion_required', { exclusions: added })
      }
      if (!entries || entriesKeep !== kept.join('\n')) {
        entries = await change.entries(current, tip.commit, before, meta)
        entriesKeep = kept.join('\n')
      }
      const alsoKept = kept.length > 0 && { keptExclusions: kept }
      const tree = await repo.createTree(entries, tip.tree)
      // Nothing to change: an empty commit would never be deployed, so the answer is the version that is already
      // there. A page given away that `main` already has is given away all the same.
      if (tree === tip.tree) {
        if (move?.early && !early) early = await resetEarly(db, slug, move, catalog, tip.commit, now)
        const last = (await repo.lastPageCommit(slug, tip.commit)) ?? tip.commit
        return { commit: last, ...(early && { accessReset: 'done' as const }), ...alsoKept }
      }
      const commit = await repo.createCommit(message, tree, tip.commit)
      // Right whether `main` moves or not; when this write fails, nothing is written to `main`.
      if (move?.early && !early) early = await resetEarly(db, slug, move, catalog, commit, now)
      const settled = { commit, created: current === null, move, catalog, early }
      // From the moment `main` may move, whatever the phone does: the catalog and the reset of the page get written.
      // Nothing of it starts before it is kept alive.
      const work = Promise.resolve().then(async () => {
        const noted = move && !move.early
        if (!(noted ? await moveMainNoted(db, repo, commit, slug, move, now) : await moveMain(repo, commit)))
          return null
        return { commit, ...(await settle(db, repo, { ...change, meta }, settled, now)), ...alsoKept }
      })
      keepAlive(work.catch(() => undefined))
      const done = await work
      if (done) return done
    }
    // Refused although `main` never moved: a rule of the repo, not another push.
    if (heads.size === 1) throw refused(422)
    throw new ContentError('head_moved')
  } catch (error) {
    // The owner gave away a page that exists: the answer says that this is done, although nothing was saved.
    if (early?.kind === 'given') markAccessReset(error)
    throw error
  }
}

/**
 * The reset of a page whose change of hands `main` would not show to a later run, before `main` moves, tried as often
 * as the write after a move. Throws when it could not be written: then the request stops before `main` moves.
 */
async function resetEarly(
  db: Db,
  slug: string,
  move: CustomerMove,
  catalog: CatalogCustomer | undefined,
  attempt: string,
  now: number,
): Promise<{ kind: 'created' | 'given'; seen: number | null }> {
  const write = { slug, names: move.names, seen: catalog?.seen ?? null, reset: true, attempt }
  for (let round = 1; ; round++) {
    try {
      const written = await recordCustomer(db, write, now)
      return { kind: move.early ?? 'given', seen: written ? now : write.seen }
    } catch (error) {
      console.error(`Catalog: the reset of ${slug} before ${attempt.slice(0, 7)} failed: ${(error as Error).name}`)
      if (round >= CUSTOMER_WRITES) throw error
    }
  }
}

/** What the commit does to the list of data that is never uploaded (changeExclusions), and the metadata with it. */
function exclusionsAfter(
  { meta, isRestore = false }: PageChange,
  before: PageMeta | null,
  held: HeldExclusions | undefined,
) {
  const { kept, added } = changeExclusions({
    held: held?.names ?? null,
    written: excludedNames(before?.syncExclude),
    next: { sync: meta.sync, names: excludedNames(meta.syncExclude) },
    isRestore,
  })
  const syncExclude = withExclusions(meta.syncExclude, kept)
  if (!fitsExclusionLimits(syncExclude)) throw new ContentError('too_many_exclusions', { exclusions: kept })
  return { meta: kept.length > 0 ? { ...meta, syncExclude } : meta, kept, added }
}

/** The customer before and after the change; null when it stays the same. */
function customerNames(
  { meta }: PageChange,
  before: PageMeta | null,
  catalog: CatalogCustomer | undefined,
): CustomerNames | null {
  const to = meta.customer ?? null
  // When page.json is broken, the catalog still holds the last one that was not.
  const from = before ? (before.customer ?? null) : catalog?.customer
  return from === undefined || from === to ? null : { from, to }
}

const sameNames = (a: CustomerNames | null | undefined, b: CustomerNames) => a?.from === b.from && a.to === b.to

/** Only the owner can say what another customer means, and only for the names they saw. */
function checkAnswer(change: PageChange, names: CustomerNames, asked: CustomerNames | null) {
  const answered = change.customerChange !== undefined
  const seenNames = change.customer === undefined || sameNames(change.customer, names)
  // A commit rebuilt on a newer `main` may find other names than the ones the request was made for.
  if (!answered || !seenNames || !sameNames(asked, names)) {
    throw new ContentError('customer_change_required', { customer: names })
  }
}

/**
 * What the commit does about the customer of the page, null when nothing:
 * - a page made again under a slug that the catalog still holds keeps nothing of the earlier one (D-41);
 * - another customer is what the owner said it is;
 * - a transfer that the owner answered for still counts when the hub finds the page at the new customer already
 *   (another device made the same change meanwhile): the old customer's access goes all the same.
 */
function customerMove(
  change: PageChange,
  created: boolean,
  names: CustomerNames | null,
  asked: CustomerNames | null | undefined,
  catalog: CatalogCustomer | undefined,
): CustomerMove | null {
  const to = change.meta.customer ?? null
  if (created) return catalog ? { names: { from: catalog.customer, to }, reset: true, early: 'created' } : null
  if (names) return { names, reset: changesHands(change, names, catalog) }
  const shown = asked ?? (change.customer && change.customer.from !== change.customer.to ? change.customer : null)
  // The names the owner saw must end where the page is now: anything else was not about this change.
  if (change.customerChange !== 'transfer' || shown?.to !== to) return null
  return { names: { from: shown.from, to }, reset: true, early: 'given' }
}

/**
 * Whether the page changes hands. A correction counts as one when the catalog names somebody else than the page.json
 * being corrected and no correction of the hub explains it: a push gave the page to that customer and nothing has
 * reset it yet.
 */
function changesHands({ customerChange }: PageChange, names: CustomerNames, catalog: CatalogCustomer | undefined) {
  if (customerChange !== 'rename') return true
  if (!catalog || catalog.customer === names.from) return false
  return !explains(catalog.notes, { from: catalog.customer, to: names.from })
}

/** Moves `main` for another customer, with the note of a corrected name (catalog/customer.ts) in place before. */
async function moveMainNoted(
  db: Db,
  repo: PageRepo,
  commit: string,
  slug: string,
  { names, reset }: CustomerMove,
  now: number,
): Promise<boolean> {
  if (!reset) await saveRename(db, slug, names, commit, now)
  // Earlier attempts may have left notes that would make this change, or one a push makes to the same customer before
  // the catalog has seen it, look like a correction. The others stay until the batch after the move: if `main` does
  // not move, a correction that is on `main` already still needs its note.
  else await run(db, dropRenamesTo(slug, names.to))
  try {
    const moved = await moveMain(repo, commit)
    if (!moved) await run(db, dropRename(slug, commit))
    return moved
  } catch (error) {
    // After any other error `main` may have moved all the same: the note stays until it expires.
    if (error instanceof ContentError || error instanceof GitHubBusyError) await run(db, dropRename(slug, commit))
    throw error
  }
}

/**
 * Moves `main`. An answer lost after GitHub did it must not look like a failure: the owner would try again and be told
 * that the page exists or has changed, because of this very commit. A clear no of GitHub gets its own code, because
 * after any other error the clients must say that they do not know what happened.
 */
async function moveMain(repo: PageRepo, commit: string): Promise<boolean> {
  try {
    return await repo.moveMain(commit)
  } catch (error) {
    if (!(error instanceof GitHubApiError) || error instanceof GitHubBusyError) throw error
    if (error.status >= 400 && error.status < 500) throw refused(error.status)
    if (await isOnMain(repo, commit).catch(() => false)) return true
    throw error
  }
}

/** Nothing was written: `main` is where it was. */
function refused(status: number): ContentError {
  console.error(`GitHub refused to move main of the content repo: ${status}`)
  return new ContentError('commit_refused')
}

const isOnMain = async (repo: PageRepo, commit: string) => repo.isAncestor(commit, (await repo.tip()).commit)

/** How many times the hub tries to write another customer before it answers that the reset is still to come. */
const CUSTOMER_WRITES = 2

/**
 * Brings the catalog up to `commit`, which is public already. Another customer goes in first, in one D1 transaction
 * with the reset of a page that changes hands, before anything is read from GitHub again. The version follows; a
 * failure there only means the catalog waits for the webhook or the cron.
 */
async function settle(
  db: Db,
  repo: PageRepo,
  { slug, message, meta }: PageChange,
  done: {
    commit: string
    created: boolean
    move: CustomerMove | null
    catalog: CatalogCustomer | undefined
    /** The reset done before `main` moved (resetEarly). */
    early: { seen: number | null } | undefined
  },
  now: number,
): Promise<{ accessReset?: AccessReset }> {
  const { commit, created, move, catalog, early } = done
  /** The row as this request found it, or as it wrote it: a row written by somebody else since is left alone. */
  let seen = early ? early.seen : (catalog?.seen ?? null)
  /** The batch of recordCustomer ran: the reset is done, whether the row took the new name or not. */
  let written = early !== undefined
  if (move && !written) {
    const write = { slug, names: move.names, seen, reset: move.reset, attempt: commit }
    for (let round = 0; round < CUSTOMER_WRITES && !written; round++) {
      try {
        if (await recordCustomer(db, write, now)) seen = now
        written = true
      } catch (error) {
        console.error(
          `Catalog: the customer of ${slug} at ${commit.slice(0, 7)} was not written: ${(error as Error).name}`,
        )
      }
    }
  }
  // A reset that could not be written yet is tried once more with the version.
  const transferred = move?.reset === true && !written
  /** Whether recordHubCommit reset the page; undefined when it could not record the version. */
  let reset: boolean | undefined
  try {
    const folder = await repo.pageFolder(commit, slug)
    if (!folder) throw new GitHubApiError(404, 'The new commit is not readable yet')
    // A page made again over a row of the catalog was handled as a move.
    const record = {
      ...{ slug, commit, treeSha: folder.tree, message, meta, created: created && !move, transferred, seen },
      isNewFolder: created,
      ...(move && { names: move.names }),
    }
    reset = (await recordHubCommit(db, record, now)).reset
  } catch (error) {
    console.error(`Catalog: ${slug} at ${commit.slice(0, 7)} was not recorded: ${(error as Error).name}`)
  }
  if (move?.reset || early) return { accessReset: written || reset ? 'done' : 'pending' }
  // Also without a question: a push gave the page to somebody else before, and the catalog had not seen it yet.
  if (reset) return { accessReset: 'done' }
  // Not recorded: the webhook or the cron resets it.
  if (!move && reset === undefined && pushedAway(catalog, meta)) return { accessReset: 'pending' }
  return {}
}

/** Whether the catalog names another customer than `meta` that no correction of the hub explains. */
function pushedAway(catalog: CatalogCustomer | undefined, meta: PageMeta): boolean {
  if (!catalog) return false
  const names = { from: catalog.customer, to: meta.customer ?? null }
  return names.from !== names.to && !explains(catalog.notes, names)
}
