// Turns a snapshot payload into the bytes, checksums and chunks that transport.ts uploads, and back.
import { type SnapshotPayload, SYNC_CHUNK_MAX_BYTES, SYNC_MAX_PAYLOAD_BYTES } from '../sync-protocol'
import { decodeValue, isRecord, PayloadTooLargeError } from './codec'

export interface PreparedSnapshot {
  /** Change generation of the sync loop when the snapshot was taken. */
  gen: number
  /** When it was taken; the loop replaces it with SyncUploadMeta.createdAt when it uploads the snapshot. */
  createdAt: number
  /** UTF-8 bytes of the whole payload. */
  size: number
  /** SHA-256 hex of the whole payload. */
  checksum: string
  /** UTF-8-safe slices of the payload, each at most the chunk limit. */
  chunks: Uint8Array[]
  /** SHA-256 hex of each chunk, same order as chunks. */
  chunkChecksums: string[]
  /** No localStorage key and no record of the app: nothing anybody could lose. */
  empty?: boolean
  /** Time of the user's last unsent change in it, set by the loop; null when the user changed nothing. */
  changedAt?: number | null
  /** SyncUploadMeta.edited, set by the loop when it uploads the snapshot. */
  edited?: boolean
}

export interface PayloadLimits {
  maxBytes: number
  chunkBytes: number
}

/** What a device holds that has no data of the app. */
export const NOTHING: SnapshotPayload = { v: 1, localStorage: [], indexedDB: [] }

const isEmpty = ({ localStorage, indexedDB }: SnapshotPayload) =>
  localStorage.length === 0 && indexedDB.every((db) => db.stores.every((store) => store.records.length === 0))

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

export function joinChunks(chunks: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

const isText = (value: unknown) => typeof value === 'string'
const isKeyPath = (value: unknown) => isText(value) || (Array.isArray(value) && value.every(isText))
const isListOf = (value: unknown, check: (item: unknown) => boolean) => Array.isArray(value) && value.every(check)

function isDatabaseDump(db: unknown): boolean {
  return (
    isRecord(db) &&
    isText(db.name) &&
    Number.isSafeInteger(db.version) &&
    (db.version as number) > 0 &&
    isListOf(
      db.stores,
      (store) =>
        isRecord(store) &&
        isText(store.name) &&
        (store.keyPath === null || isKeyPath(store.keyPath)) &&
        typeof store.autoIncrement === 'boolean' &&
        isListOf(
          store.indexes,
          (index) =>
            isRecord(index) &&
            isText(index.name) &&
            isKeyPath(index.keyPath) &&
            typeof index.unique === 'boolean' &&
            typeof index.multiEntry === 'boolean',
        ) &&
        isListOf(store.records, (record) => Array.isArray(record) && record.length === 2),
    )
  )
}

/** Strict inverse of serializePayload: throws when the bytes are not a payload v1 this browser can write back. */
export function parsePayload(bytes: Uint8Array): SnapshotPayload {
  const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  if (
    !isRecord(payload) ||
    payload.v !== 1 ||
    !isListOf(payload.localStorage, (entry) => Array.isArray(entry) && entry.length === 2 && entry.every(isText)) ||
    !isListOf(payload.indexedDB, isDatabaseDump)
  ) {
    throw new Error('the snapshot is not a payload of version 1')
  }
  const valid = payload as unknown as SnapshotPayload
  // Decoding every value once finds an unknown type before any storage is touched.
  for (const db of valid.indexedDB) for (const store of db.stores) decodeValue(store.records)
  return valid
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
  return { gen, createdAt, size: bytes.byteLength, checksum, chunks, chunkChecksums, empty: isEmpty(payload) }
}
