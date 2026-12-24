import type { Db } from '@docs-hub/db'
import { backupJson, payloadVersionOf, snapshotManifest } from '@docs-hub/shared'
import { MAX_COMMIT_ROUNDS } from '../content/commit-page.ts'
import { isRefused, type TreeEntry } from '../content/page-repo.ts'
import { GitHubApiError } from '../github/errors.ts'
import { readAccessBackup } from './access.ts'
import type { BackupRepo } from './backup-repo.ts'
import { beginChunk, dropProgress, isWaiting, markBackedUp, nextBackupJob, saveProgress } from './snapshots.ts'

// One cron run of the backup (D-22, docs/ARCHITECTURE.md §4.8). It copies at most one chunk of one snapshot as a git
// blob and notes it in kv_cache; the run that copies the last chunk also makes the commit. Until then nobody sees
// anything in the repo, and a run that fails or is killed only repeats its own chunk.

/** The run planned in the first five minutes after 20:00 UTC, 03:00 in Vietnam, backs up the access settings instead. */
const isAccessRun = (scheduledTime: number): boolean => {
  const at = new Date(scheduledTime)
  return at.getUTCHours() === 20 && at.getUTCMinutes() < 5
}

/**
 * Runs that may begin the same chunk before the copy is given up and the other pages get their turn: an hour, so a
 * shorter bad spell of GitHub does not make a large copy start over. Every failure counts, also a 5xx: it may be the
 * answer to this very chunk, and not counting it would stop the backup of every page.
 */
export const MAX_TRIES = 12

const file = { mode: '100644', type: 'blob' } as const

/**
 * Puts `entries` over the root tree in a commit on `main`, without force; null when the repo already has them.
 * `isWanted` is asked last of all, because the snapshot can go at any moment; false when it is not any more. Its blobs
 * stay in the repo without a commit until GitHub cleans up.
 */
async function commitEntries(
  repo: BackupRepo,
  message: string,
  entries: TreeEntry[],
  isWanted = async () => true,
): Promise<string | null | false> {
  for (let round = 0; round < MAX_COMMIT_ROUNDS; round++) {
    const tip = await repo.tip()
    const tree = await repo.createTree(entries, tip.tree)
    if (tree === tip.tree) return null
    const commit = await repo.createCommit(message, tree, tip.commit)
    if (!(await isWanted())) return false
    if (await repo.moveMain(commit)) return commit
  }
  throw new GitHubApiError(422, 'GitHub refused to move main of the backup repo')
}

async function backUpAccess(db: Db, repo: BackupRepo): Promise<string | null> {
  await repo.requirePrivate()
  const content = backupJson(await readAccessBackup(db))
  const commit = await commitEntries(repo, 'backup: access.json', [{ ...file, path: 'access.json', content }])
  return commit ? `access.json at ${commit.slice(0, 7)}` : null
}

async function backUpNextChunk(db: Db, repo: BackupRepo, now: number): Promise<string | null> {
  const job = await nextBackupJob(db, now)
  if (!job) return null
  const { slug, snapshot, customer, progress } = job
  if (progress.tries >= MAX_TRIES) {
    await dropProgress(db, snapshot.id)
    return `${slug} snapshot ${snapshot.id} given up after ${MAX_TRIES} tries`
  }
  // First, so that GitHub being down altogether does not count as a try.
  await repo.requirePrivate()
  const text = await beginChunk(db, progress, now)
  if (text === null) return `${slug} snapshot ${snapshot.id} is gone`
  const blobs = [...progress.blobs, await repo.uploadText(text)]
  const payloadVersion = blobs.length === 1 ? payloadVersionOf(text.slice(0, 20)) : progress.payloadVersion
  if (blobs.length < snapshot.chunks) {
    await saveProgress(db, { snapshotId: snapshot.id, payloadVersion, blobs, tries: 0 }, now)
    return `${slug} snapshot ${snapshot.id}, ${blobs.length} of ${snapshot.chunks} chunks`
  }

  const files = blobs.map((sha, i) => ({ ...file, path: `payload-${String(i + 1).padStart(3, '0')}.txt`, sha }))
  const names = files.map(({ path }) => path)
  const manifest = backupJson(snapshotManifest(slug, snapshot, payloadVersion, names, customer))
  let latest: string
  try {
    // A tree of its own replaces the whole folder, so no file of a longer snapshot stays behind.
    latest = await repo.createTree([{ ...file, path: 'manifest.json', content: manifest }, ...files])
  } catch (error) {
    // GitHub no longer has a blob of an earlier run: copy the snapshot again.
    if (isRefused(error)) await dropProgress(db, snapshot.id)
    throw error
  }
  const isWanted = () => isWaiting(db, snapshot.id)
  const unwanted = `${slug} snapshot ${snapshot.id} is done or gone, not committed`
  if (!(await isWanted())) return unwanted
  const folder: TreeEntry = { path: `snapshots/${slug}/latest`, mode: '040000', type: 'tree', sha: latest }
  const commit = await commitEntries(repo, `backup: ${slug}`, [folder], isWanted)
  if (commit === false) return unwanted
  await markBackedUp(db, snapshot.id, now)
  return `${slug} snapshot ${snapshot.id} ${commit ? `at ${commit.slice(0, 7)}` : 'was already there'}`
}

/**
 * Returns what was done, for the log; null when there was nothing to do. `scheduledTime` is when the run was planned:
 * one started late is still the one for access.json, and the next is not.
 */
export function runBackup(db: Db, repo: BackupRepo, scheduledTime: number, now: number): Promise<string | null> {
  return isAccessRun(scheduledTime) ? backUpAccess(db, repo) : backUpNextChunk(db, repo, now)
}
