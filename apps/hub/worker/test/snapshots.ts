// Test and measurement helper only: app data snapshots as the gate stores them (docs/ARCHITECTURE.md §4.6, T5.2).

import { type Db, syncChunks, syncSnapshots } from '@docs-hub/db'
import { sha256Hex } from '@docs-hub/shared'
import { SYNC_CHUNK_MAX_BYTES } from '../../../gate/src/sync-protocol.ts'

/** Cuts text as sync.js does: rows of at most SYNC_CHUNK_MAX_BYTES that never split a character. */
export function rowsOf(payload: string, maxBytes = SYNC_CHUNK_MAX_BYTES): string[] {
  const bytes = new TextEncoder().encode(payload)
  // Without ignoreBOM a row that starts with U+FEFF would lose that character.
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const rows: string[] = []
  for (let start = 0; start < bytes.length; ) {
    let end = Math.min(start + maxBytes, bytes.length)
    while (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--
    rows.push(decoder.decode(bytes.subarray(start, end)))
    start = end
  }
  return rows
}

/** A payload v1 of invented records, a little over `size` bytes, with characters of one to four bytes. */
export function payloadOf(size: number, note = 'bản đầu'): string {
  const value = `Đã kiểm tra thiết bị ở phòng máy, cần thay ổ đĩa 💾 (${note})`
  const record = (i: number) => JSON.stringify([i, { id: i, ghiChú: value, html: '<a href="x">\\n</a>' }])
  const bytesPerRecord = new TextEncoder().encode(`${record(1_000_000)},`).byteLength
  const records = Array.from({ length: Math.ceil(size / bytesPerRecord) }, (_, i) => record(1_000_000 + i))
  const store = `{"name":"ghi-chu","keyPath":null,"autoIncrement":false,"indexes":[],"records":[${records.join(',')}]}`
  return `{"v":1,"localStorage":[],"indexedDB":[{"name":"app","version":1,"stores":[${store}]}]}`
}

/** Stores a snapshot and returns its id; completed at `completedAt`, changed 5 s before, unless `fields` say otherwise. */
export async function addSnapshot(
  db: Db,
  slug: string,
  payload: string,
  completedAt: Date,
  fields: Partial<typeof syncSnapshots.$inferInsert> = {},
): Promise<number> {
  const rows = rowsOf(payload)
  const [row] = await db
    .insert(syncSnapshots)
    .values({
      slug,
      uploadId: crypto.randomUUID(),
      deviceId: '0c0f0e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00',
      size: new TextEncoder().encode(payload).byteLength,
      checksum: await sha256Hex(payload),
      chunkCount: rows.length,
      createdAt: new Date(completedAt.getTime() - 5000),
      receivedAt: completedAt,
      completedAt,
      ...fields,
    })
    .returning({ id: syncSnapshots.id })
  const id = row?.id ?? 0
  for (const [idx, data] of rows.entries()) await db.insert(syncChunks).values({ snapshotId: id, idx, data })
  return id
}
