// Measurement-only scenarios for the backup (T5.4), run by github-cpu.ts: a run of each cron trigger and one chunk of the
// download. GitHub's answers are prepared strings, so only the Worker's own work is measured. Never
// imported by worker/index.ts.

import { env } from 'cloudflare:workers'
import { type Db, eq, kvCache, pages, syncChunks, syncSnapshots } from '@docs-hub/db'
import { BACKUP_PROGRESS_KEY } from '@docs-hub/shared'
import { SYNC_CHUNK_MAX_BYTES } from '../../../gate/src/sync-protocol.ts'
import { createGitHubBackupRepo } from '../backup/backup-repo.ts'
import { createGitHubContentRepo } from '../catalog/content-repo.ts'
import { CONTENT_HEAD_KEY } from '../catalog/reconcile.ts'
import { runCron } from '../cron/index.ts'
import { createApp } from '../index.ts'
import { TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { rowsOf } from '../test/snapshots.ts'
import { CONFIG as AUTH_CONFIG, type AuthSetup } from './auth-scenarios.ts'

/** Not the run for access.json. */
const NOW = Date.parse('2026-12-13T01:00:00Z')

/** A full row of sync_chunks; sync.js writes JSON like this for records with Vietnamese or plain text. */
function fullChunk(note: string): string {
  const record = JSON.stringify({ id: 1_000_000, note, html: '<a href="x">', done: false })
  return rowsOf(record.repeat(Math.ceil(SYNC_CHUNK_MAX_BYTES / record.length)))[0] ?? ''
}
const VIETNAMESE = 'Đã kiểm tra thiết bị ở phòng máy, cần thay ổ đĩa'
const PLAIN = 'Checked the machine in the server room, replace a disk'

/** What a batch of operations finds in D1: one snapshot to copy for all of it, one per operation, or none. */
type Waiting = 'chunks' | 'last-chunks' | 'nothing'

export interface BackupSetup {
  db: Db
  /** A run of the 15-minute trigger: reconcile and purge. */
  catalogCron(): Promise<void>
  /** A run of the trigger of the backup. */
  backupCron(): Promise<void>
  download(): Promise<void>
  prepare(waiting: Waiting, note: string, repeat: number): Promise<void>
}

async function addSnapshot(db: Db, slug: string, rows: number, data: string, backedUpAt: Date | null): Promise<void> {
  const values = { slug, uploadId: slug, deviceId: 'd', size: data.length * rows, checksum: 'c', chunkCount: rows }
  const at = new Date(NOW)
  const [row] = await db
    .insert(syncSnapshots)
    .values({ ...values, createdAt: at, completedAt: at, backedUpAt })
    .returning({ id: syncSnapshots.id })
  for (let idx = 0; idx < rows; idx++) await db.insert(syncChunks).values({ snapshotId: row?.id ?? 0, idx, data })
}

export function setupBackup(db: Db, auth: AuthSetup): BackupSetup {
  const sha = (digit: string) => digit.repeat(40)
  const branch = JSON.stringify({ commit: { sha: sha('a'), commit: { message: 'm', tree: { sha: sha('b') } } } })
  // About as long as GitHub's description of a repo.
  const description = JSON.stringify({ private: true, urls: 'https://api.github.test/repos/'.repeat(200) })
  const request = async (path: string, init: RequestInit = {}) => {
    // Sending the request turns its text into bytes; that is the Worker's cost too.
    const sent = new Request(`https://api.github.test${path}`, init)
    if (sent.body) await sent.arrayBuffer()
    if (path.endsWith('/docs-hub-backup')) return new Response(description)
    return new Response(path.includes('/branches/') ? branch : `{"sha":"${sha('c')}"}`)
  }
  const backup = createGitHubBackupRepo({ request }, { owner: 'owner-test', name: 'docs-hub-backup' })
  const content = createGitHubContentRepo({ request }, { owner: 'owner-test', name: 'docs-hub-content' })
  const deps = { contentRepo: () => content, backupRepo: () => backup, now: () => NOW }
  const app = createApp(() => ({ ok: true, auth: auth.auth, config: AUTH_CONFIG }))

  return {
    db,
    catalogCron: () => runCron({ cron: '*/15 * * * *', scheduledTime: NOW }, env, deps),
    backupCron: () => runCron({ cron: '*/5 * * * *', scheduledTime: NOW }, env, deps),
    async download() {
      const row = await db.query.syncSnapshots.findFirst()
      const path = `/api/backup/snapshots/${row?.id}/chunks/0`
      const response = await app.request(TEST_HUB_ORIGIN + path, { headers: { Cookie: auth.cookie } }, env)
      if (response.status !== 200) throw new Error(`GET ${path} answered ${response.status}`)
      await response.arrayBuffer()
    },
    async prepare(waiting, note, repeat) {
      await db.batch([
        db.delete(syncChunks),
        db.delete(syncSnapshots),
        db.delete(kvCache).where(eq(kvCache.key, BACKUP_PROGRESS_KEY)),
        db.delete(pages),
        // The catalog is at HEAD, as in almost every run.
        db
          .insert(kvCache)
          .values({ key: CONTENT_HEAD_KEY, value: sha('a') })
          .onConflictDoUpdate({ target: kvCache.key, set: { value: sha('a') } }),
      ])
      const data = fullChunk(note)
      if (waiting === 'last-chunks') {
        for (let i = 0; i < repeat; i++) await addSnapshot(db, `page-${i}`, 1, data, null)
      } else if (waiting === 'chunks') {
        // One more than the batch copies, so none of its operations makes the commit.
        await addSnapshot(db, 'page', repeat + 1, data, null)
      } else {
        await addSnapshot(db, 'page', 1, data, new Date(NOW))
      }
    },
  }
}

const DEFINITIONS: Record<string, [Waiting, note: string, run: (s: BackupSetup) => Promise<unknown>]> = {
  'backup-idle': ['nothing', PLAIN, (s) => s.backupCron()],
  'backup-chunk-plain': ['chunks', PLAIN, (s) => s.backupCron()],
  'backup-chunk-vietnamese': ['chunks', VIETNAMESE, (s) => s.backupCron()],
  // The heaviest run: a full chunk that is the last one, so the commit follows.
  'backup-last-chunk': ['last-chunks', VIETNAMESE, (s) => s.backupCron()],
  'cron-idle': ['nothing', PLAIN, (s) => s.catalogCron()],
  'backup-download-plain': ['nothing', PLAIN, (s) => s.download()],
  'backup-download-vietnamese': ['nothing', VIETNAMESE, (s) => s.download()],
}

export const BACKUP_SCENARIOS = Object.fromEntries(Object.entries(DEFINITIONS).map(([name, [, , run]]) => [name, run]))
export const BACKUP_PREPARE = Object.fromEntries(
  Object.entries(DEFINITIONS).map(([name, [waiting, note]]) => [
    name,
    (s: BackupSetup, repeat: number) => s.prepare(waiting, note, repeat),
  ]),
)
