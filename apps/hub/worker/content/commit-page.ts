import { waitUntil } from 'cloudflare:workers'
import type { Db } from '@docs-hub/db'
import type { AccessReset, CustomerChange, CustomerNames, PageMeta } from '@docs-hub/shared'
import {
  type CatalogCustomer,
  catalogCustomer,
  dropRename,
  dropRenamesOf,
  explains,
  run,
  saveRename,
} from '../catalog/customer.ts'
import { parsePageMeta, recordCustomer, recordHubCommit } from '../catalog/reconcile.ts'
import { GitHubApiError, GitHubBusyError } from '../github/errors.ts'
import { ContentError } from './errors.ts'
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
  /** Metadata of the page after the commit, for the catalog. */
  meta: PageMeta
  /** What another customer in `meta` means; undefined when the request does not say. */
  customerChange: CustomerChange | undefined
  /** The two names the owner answered for, when the request says; another pair is asked about again. */
  customer?: CustomerNames | undefined
  /** Throws when the page must not be changed as it is now; runs again on every new HEAD. */
  check(current: PageFolder | null): void
  /**
   * The tree entries to put over the root tree, all under `pages/<slug>`; built once, after the first check. `before` is
   * the page.json of now, null when there is none that can be read.
   */
  entries(current: PageFolder | null, tip: string, before: PageMeta | null): Promise<TreeEntry[]>
}

/** page.json as the content repo writes it: 2 spaces, a final newline and only the fields that are set. */
export function pageJson(meta: PageMeta): string {
  const { title, type, project, customer, status, summary, tags, appliesTo, verifiedAt, spa, sync } = meta
  const entry = meta.entry === DEFAULT_ENTRY ? undefined : meta.entry
  const fields = { title, type, project, customer, status, summary, tags, appliesTo, verifiedAt, entry, spa, sync }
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
}

/** Another customer and what the hub does about it once `main` has moved. */
interface CustomerMove {
  names: CustomerNames
  /** The page changes hands: a transfer, or a correction on top of a push that gave the page to somebody else. */
  reset: boolean
}

/** Commits the change and shows it in the catalog. */
export async function commitPage(db: Db, repo: PageRepo, change: PageChange, now: number): Promise<Committed> {
  const { slug, message } = change
  let entries: TreeEntry[] | undefined
  /** The names of the first round: an answer is for them only. */
  let asked: CustomerNames | null | undefined
  const heads = new Set<string>()
  for (let round = 0; round < MAX_COMMIT_ROUNDS; round++) {
    const tip = await repo.tip()
    heads.add(tip.commit)
    const current = await repo.pageFolder(tip.commit, slug)
    change.check(current)
    const before = current && parsePageMeta(await repo.readPageJson(tip.commit, slug))
    const catalog = await catalogCustomer(db, slug, now)
    // A page that is made now keeps nothing: recordHubCommit resets whatever an earlier one left (D-41).
    const names = current && customerNames(change, before, catalog)
    asked = asked === undefined ? names : asked
    if (names) checkAnswer(change, names, asked)
    entries ??= await change.entries(current, tip.commit, before)
    const tree = await repo.createTree(entries, tip.tree)
    // Nothing to change: an empty commit would never be deployed, so the answer is the version that is already there.
    if (tree === tip.tree) return { commit: (await repo.lastPageCommit(slug, tip.commit)) ?? tip.commit }
    const commit = await repo.createCommit(message, tree, tip.commit)
    const move = names && { names, reset: changesHands(change, names, catalog) }
    if (move ? await moveMainNoted(db, repo, commit, slug, move, now) : await moveMain(repo, commit)) {
      // Whatever the phone does now, the catalog and the reset of the page are written.
      const done = settle(db, repo, change, { commit, created: current === null, move, catalog }, now)
      waitUntil(done)
      return { commit, ...(await done) }
    }
  }
  // Refused although `main` never moved: a rule of the repo, not another push.
  if (heads.size === 1) throw refused(422)
  throw new ContentError('head_moved')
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
  // An earlier attempt with the same names may have left one, which would make this change look like a correction.
  else await run(db, dropRenamesOf(slug, names))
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
  done: { commit: string; created: boolean; move: CustomerMove | null; catalog: CatalogCustomer | undefined },
  now: number,
): Promise<{ accessReset?: AccessReset }> {
  const { commit, created, move, catalog } = done
  /** The row as this request found it, or as it wrote it: a row written by somebody else since is left alone. */
  let seen = catalog?.seen ?? null
  let written = false
  if (move) {
    const write = { slug, customer: move.names.to, seen, reset: move.reset, attempt: commit }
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
  let resetLater = false
  try {
    const folder = await repo.pageFolder(commit, slug)
    if (!folder) throw new GitHubApiError(404, 'The new commit is not readable yet')
    const record = { slug, commit, treeSha: folder.tree, message, meta, created, transferred, seen }
    resetLater = (await recordHubCommit(db, record, now)).reset && transferred
  } catch (error) {
    console.error(`Catalog: ${slug} at ${commit.slice(0, 7)} was not recorded: ${(error as Error).name}`)
  }
  if (!move?.reset) return {}
  return { accessReset: written || resetLater ? 'done' : 'pending' }
}
