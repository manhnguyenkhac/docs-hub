// Turns a snapshot payload into the bytes, checksums and chunks that transport.ts uploads.
import { type SnapshotPayload, SYNC_CHUNK_MAX_BYTES, SYNC_MAX_PAYLOAD_BYTES } from '../sync-protocol'
import { PayloadTooLargeError } from './codec'

export interface PreparedSnapshot {
  /** Change generation of the sync loop when the snapshot was taken. */
  gen: number
  /** Device time of the snapshot, epoch milliseconds. */
  createdAt: number
  /** UTF-8 bytes of the whole payload. */
  size: number
  /** SHA-256 hex of the whole payload. */
  checksum: string
  /** UTF-8-safe slices of the payload, each at most the chunk limit. */
  chunks: Uint8Array[]
  /** SHA-256 hex of each chunk, same order as chunks. */
  chunkChecksums: string[]
}

export interface PayloadLimits {
  maxBytes: number
  chunkBytes: number
}

const encoder = new TextEncoder()

/** JSON of the payload as UTF-8; deterministic because collect.ts sorts keys, databases and records. */
export function serializePayload(payload: SnapshotPayload): Uint8Array {
  return encoder.encode(JSON.stringify(payload))
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  let hex = ''
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/**
 * Splits UTF-8 bytes into views of at most maxBytes, never inside a multi-byte character, so every chunk decodes
 * on its own (sync_chunks.data stays TEXT).
 */
export function splitUtf8(bytes: Uint8Array, maxBytes: number): Uint8Array[] {
  if (maxBytes < 4) throw new RangeError('maxBytes must be at least 4')
  const chunks: Uint8Array[] = []
  let start = 0
  while (bytes.byteLength - start > maxBytes) {
    let end = start + maxBytes
    // Back off while the byte at the cut is a continuation byte (10xxxxxx); at most 3 steps.
    for (let i = 0; i < 3 && ((bytes[end] ?? 0) & 0xc0) === 0x80; i++) end--
    chunks.push(bytes.subarray(start, end))
    start = end
  }
  chunks.push(bytes.subarray(start))
  return chunks
}

export async function preparePayload(
  payload: SnapshotPayload,
  gen: number,
  createdAt: number,
  limits: PayloadLimits = { maxBytes: SYNC_MAX_PAYLOAD_BYTES, chunkBytes: SYNC_CHUNK_MAX_BYTES },
): Promise<PreparedSnapshot> {
  const bytes = serializePayload(payload)
  if (bytes.byteLength > limits.maxBytes) throw new PayloadTooLargeError(bytes.byteLength)
  const chunks = splitUtf8(bytes, limits.chunkBytes)
  const checksum = await sha256Hex(bytes)
  // One chunk is the whole payload: reuse its checksum instead of hashing it twice.
  const chunkChecksums = chunks.length === 1 ? [checksum] : await Promise.all(chunks.map((c) => sha256Hex(c)))
  return { gen, createdAt, size: bytes.byteLength, checksum, chunks, chunkChecksums }
}
