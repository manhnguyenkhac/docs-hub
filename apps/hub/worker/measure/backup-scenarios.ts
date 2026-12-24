// Measurement-only scenarios for the backup (T5.4), run by github-cpu.ts: a run of each cron trigger, one chunk of the
// download and one of a copy brought back (issue #64). GitHub's answers are prepared strings, so only the Worker's own work is measured. Never
// imported by worker/index.ts.

import { env } from 'cloudflare:workers'
import { type Db, eq, kvCache, pages, syncChunks, syncSnapshots } from '@docs-hub/db'
import { BACKUP_PROGRESS_KEY, SYNC_EXCLUDE_PREFIX, sha256Hex } from '@docs-hub/shared'
import { SYNC_CHUNK_MAX_BYTES, SYNC_META_HEADER } from '../../../gate/src/sync-protocol.ts'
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
function fullChunk(note: string, maxBytes = SYNC_CHUNK_MAX_BYTES): string {
  const record = JSON.stringify({ id: 1_000_000, note, html: '<a href="x">', done: false })
  return rowsOf(record.repeat(Math.ceil(maxBytes / record.length)), maxBytes)[0] ?? ''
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
  /** One chunk that is a whole upload: stored, made the current copy and followed by the list. */
  importChunk(): Promise<void>
  importMiddle(): Promise<void>
  prepare(waiting: Waiting, note: string, repeat: number, chunkBytes?: number): Promise<void>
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

/** Chunks of one upload between the first and the last; all of them have to fit in the largest payload. */
const MIDDLE_CHUNKS = 60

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
  const chunk = { body: new Uint8Array(), chunkSize: 0, chunkChecksum: '' }
  /** The upload that `importMiddle` goes on with: its first chunk is stored, the last one never comes. */
  let going = { upload: '', next: 0 }

  async function sendChunk(upload: string, idx: number, count: number) {
    const { body, chunkSize, chunkChecksum } = chunk
    const whole = { upload, count, size: chunkSize * count, checksum: upload.replaceAll('-', '').repeat(2) }
    const meta = { v: 1, ...whole, idx, chunkSize, chunkChecksum, baseVersion: null, reset: 0 }
    const headers = { Cookie: auth.cookie, Origin: TEST_HUB_ORIGIN, [SYNC_META_HEADER]: JSON.stringify(meta) }
    const path = '/api/pages/page/snapshots/import'
    const response = await app.request(TEST_HUB_ORIGIN + path, { method: 'POST', headers, body }, env)
    if (response.status !== (idx + 1 < count ? 202 : 200)) throw new Error(`POST ${path} answered ${response.status}`)
    await response.arrayBuffer()
  }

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
    async importChunk() {
      // Another upload and checksum each time: the hub does not store the current copy twice.
      await sendChunk(crypto.randomUUID(), 0, 1)
    },
    async importMiddle() {
      if (going.next === 0 || going.next > MIDDLE_CHUNKS) {
        going = { upload: crypto.randomUUID(), next: 1 }
        await sendChunk(going.upload, 0, MIDDLE_CHUNKS + 2)
      }
      await sendChunk(going.upload, going.next++, MIDDLE_CHUNKS + 2)
    },
    async prepare(waiting, note, repeat, chunkBytes) {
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
      const data = fullChunk(note, chunkBytes)
      // Bytes, as they reach the Worker: turning the text into them is the browser's cost.
      const body = new TextEncoder().encode(data)
      Object.assign(chunk, { body, chunkSize: body.byteLength, chunkChecksum: await sha256Hex(data) })
      going = { upload: '', next: 0 }
      const page = { slug: 'page', title: 'Trang', type: 'app', project: 'Dự án', status: 'active', sync: true }
      const key = `${SYNC_EXCLUDE_PREFIX}page`
      await db.batch([
        db.insert(pages).values(page),
        db.insert(kvCache).values({ key, value: '{"names":[],"fingerprint":""}' }).onConflictDoNothing(),
      ])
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

type Definition = [Waiting, note: string, run: (s: BackupSetup) => Promise<unknown>, chunkBytes?: number]
const DEFINITIONS: Record<string, Definition> = {
  'backup-idle': ['nothing', PLAIN, (s) => s.backupCron()],
  'backup-chunk-plain': ['chunks', PLAIN, (s) => s.backupCron()],
  'backup-chunk-vietnamese': ['chunks', VIETNAMESE, (s) => s.backupCron()],
  // The heaviest run: a full chunk that is the last one, so the commit follows.
  'backup-last-chunk': ['last-chunks', VIETNAMESE, (s) => s.backupCron()],
  'cron-idle': ['nothing', PLAIN, (s) => s.catalogCron()],
  'backup-download-plain': ['nothing', PLAIN, (s) => s.download()],
  'backup-download-vietnamese': ['nothing', VIETNAMESE, (s) => s.download()],
  // The chunks of all but the largest payloads (PIECE_BYTES in src/lib/backup-file.ts), then a full one.
  'backup-import': ['nothing', VIETNAMESE, (s) => s.importChunk(), 100_000],
  'backup-import-full': ['nothing', VIETNAMESE, (s) => s.importChunk()],
  // Neither the first nor the last of its upload, as most of them are.
  'backup-import-middle': ['nothing', VIETNAMESE, (s) => s.importMiddle(), 100_000],
  'backup-import-middle-full': ['nothing', VIETNAMESE, (s) => s.importMiddle()],
}

export const BACKUP_SCENARIOS = Object.fromEntries(Object.entries(DEFINITIONS).map(([name, [, , run]]) => [name, run]))
export const BACKUP_PREPARE = Object.fromEntries(
  Object.entries(DEFINITIONS).map(([name, [waiting, note, , chunkBytes]]) => [
    name,
    (s: BackupSetup, repeat: number) => s.prepare(waiting, note, repeat, chunkBytes),
  ]),
)
