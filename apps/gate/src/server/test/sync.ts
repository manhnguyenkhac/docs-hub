// Uploads and stored snapshots for the tests of the data sync.
import { excludedNames, excludeFingerprint, type SyncExclude } from '@docs-hub/shared/sync-exclude'
import { sha256Hex, splitUtf8 } from '../../client/payload.ts'
import { SYNC_CHUNK_MAX_BYTES, type SyncUploadMeta } from '../../sync-protocol.ts'
import { env, SLUG, send, type Visitor } from './harness.ts'

// For the page script's transport, which sync.test.ts runs: the Workers types leave these browser options out.
declare global {
  interface RequestInit<Cf = CfProperties> {
    credentials?: 'same-origin'
    keepalive?: boolean
  }
}

export const DEVICE = '11111111-1111-4111-8111-111111111111'
export const STATE = '/__hub/sync/state'
export const SNAPSHOT = '/__hub/sync/snapshot'
/** What sync.js and the browser add to a request of the page itself. */
export const FROM_PAGE = { 'X-Docs-Hub-Sync': '1', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin' }

// --- Uploads ---

export interface Upload {
  chunks: Uint8Array<ArrayBuffer>[]
  meta: Omit<SyncUploadMeta, 'idx' | 'chunkSize' | 'chunkChecksum'>
}

/** An upload of `text`, cut like the page script does, or (ASCII text) into `parts` equal chunks. */
export async function prepare(text: string, change: Partial<SyncUploadMeta> = {}, parts?: number): Promise<Upload> {
  const bytes = new TextEncoder().encode(text)
  const length = bytes.byteLength / (parts ?? 1)
  const chunks = parts
    ? Array.from({ length: parts }, (_, idx) => bytes.slice(idx * length, (idx + 1) * length))
    : (splitUtf8(bytes, SYNC_CHUNK_MAX_BYTES) as Uint8Array<ArrayBuffer>[])
  return {
    chunks,
    meta: {
      v: 1,
      upload: crypto.randomUUID(),
      count: chunks.length,
      size: bytes.byteLength,
      checksum: await sha256Hex(bytes),
      deviceId: DEVICE,
      baseVersion: null,
      createdAt: Date.now(),
      edited: false,
      reset: 0,
      reason: 'interval',
      ...change,
    },
  }
}

export async function chunkMeta({ chunks, meta }: Upload, idx: number) {
  const chunk = chunks[idx] as Uint8Array
  return { ...meta, idx, chunkSize: chunk.byteLength, chunkChecksum: await sha256Hex(chunk) }
}

/** POSTs a chunk as the page does; `change` and `visitor` make it wrong. */
export async function sendChunk(
  upload: Upload,
  idx: number,
  visitor: Visitor,
  change: Record<string, unknown> = {},
): Promise<Response> {
  const meta = JSON.stringify({ ...(await chunkMeta(upload, idx)), ...change })
  return send(SNAPSHOT, {
    method: 'POST',
    body: upload.chunks[idx] as Uint8Array<ArrayBuffer>,
    ...visitor,
    headers: { ...FROM_PAGE, 'X-Docs-Hub-Sync-Meta': meta, ...visitor.headers },
  })
}

// --- Rows ---

/** A page in the catalog, with sync switched on unless `sync` is 0; then the hub notes its list, here an empty one. */
export async function addPage(slug: string, sync = 1): Promise<void> {
  if (sync) await setExclude(slug, {})
  await env.DB.prepare(
    `INSERT OR REPLACE INTO pages (slug, title, type, project, status, sync)
     VALUES (?, 'Trang', 'app', 'thu', 'active', ?)`,
  )
    .bind(slug, sync)
    .run()
}

interface SeededSnapshot {
  slug?: string
  size?: number
  createdAt?: number
  receivedAt?: number
  unfinished?: boolean
  edited?: boolean
}

/** A stored snapshot that claims `size` bytes; its only chunk is tiny. */
export async function seed(id: number, row: SeededSnapshot = {}): Promise<void> {
  const { slug = SLUG, size = 1, createdAt = Date.now() - 100_000 + id, unfinished = false } = row
  const { receivedAt = createdAt, edited = false } = row
  const checksum = String(id).padStart(64, '0')
  const completedAt = unfinished ? null : receivedAt
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sync_snapshots
         (id, upload_id, slug, device_id, size, checksum, chunk_count, created_at, received_at, completed_at, edited)
       VALUES (?, ?, ?, ?, ?, ?, 2, ?, ?, ?, ?)`,
    ).bind(id, crypto.randomUUID(), slug, DEVICE, size, checksum, createdAt, receivedAt, completedAt, Number(edited)),
    env.DB.prepare("INSERT INTO sync_chunks (snapshot_id, idx, data) VALUES (?, 0, 'x')").bind(id),
  ])
}

/** What the hub writes while it copies a snapshot to the backup repo, and removes when the copy has ended. */
export async function setBackup(snapshotId: number | null): Promise<void> {
  await env.DB.prepare("DELETE FROM kv_cache WHERE key = 'backup:progress'").run()
  if (snapshotId === null) return
  await env.DB.prepare("INSERT INTO kv_cache (key, value) VALUES ('backup:progress', ?)")
    .bind(JSON.stringify({ snapshotId, next: 3, payloadVersion: 1, blobs: [] }))
    .run()
}

/** What the hub leaves behind when it resets a page: every snapshot id up to `id` is from before. */
export async function setReset(slug: string, id: number): Promise<void> {
  await env.DB.prepare('INSERT OR REPLACE INTO kv_cache (key, value) VALUES (?, ?)')
    .bind(`sync:reset:${slug}`, String(id))
    .run()
}

/** What the hub writes when it sees a list in page.json; returns the fingerprint. The value itself can be given too. */
export async function setExclude(slug: string, list: Partial<SyncExclude> | string): Promise<string> {
  const names = typeof list === 'string' ? [] : excludedNames(list)
  const fingerprint = await excludeFingerprint(names)
  await env.DB.prepare('INSERT OR REPLACE INTO kv_cache (key, value) VALUES (?, ?)')
    .bind(`sync:exclude:${slug}`, typeof list === 'string' ? list : JSON.stringify({ names, fingerprint }))
    .run()
  return fingerprint
}

export async function rows<T = { id: number }>(sql: string): Promise<T[]> {
  return (await env.DB.prepare(sql).all<T>()).results
}

export async function snapshotIds(): Promise<number[]> {
  return (await rows('SELECT id FROM sync_snapshots ORDER BY id')).map(({ id }) => id)
}

/** The snapshots that chunks belong to: more than `snapshotIds` means chunks were left behind. */
export async function chunkOwners(): Promise<number[]> {
  return (await rows('SELECT DISTINCT snapshot_id AS id FROM sync_chunks ORDER BY id')).map(({ id }) => id)
}
