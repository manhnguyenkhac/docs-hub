// POST /__hub/sync/snapshot: one chunk of a snapshot per request (docs/ARCHITECTURE.md §4.6). Each request is checked
// on its own within the CPU limit; the checksum of the whole payload is only compared, never computed here. The hub
// takes a copy from a backup the same way (receiveChunk; apps/hub/worker/routes/snapshots.ts).
import { toHex } from '@docs-hub/shared/gate'
import * as z from '@docs-hub/shared/zod-mini'
import {
  SYNC_CHUNK_MAX_BYTES,
  SYNC_DEVICE_ID_PATTERN,
  SYNC_EXCLUDE_CHANGED_STATUS,
  SYNC_MAX_CHUNKS,
  SYNC_MAX_PAYLOAD_BYTES,
  SYNC_META_HEADER,
  SYNC_PUSH_REASONS,
  type SyncUploadMeta,
  type SyncUploadResponse,
} from '../sync-protocol.ts'
import { json, notFound } from './responses.ts'
import {
  infoOf,
  makeRoom,
  markEdited,
  type Removal,
  readSnapshots,
  type SnapshotRow,
  secondsToWait,
  sentBefore,
  storeChunk,
} from './sync-store.ts'
import type { Visit } from './visit.ts'

const uuid = () => z.string().check(z.regex(SYNC_DEVICE_ID_PATTERN))
const sha256 = () => z.string().check(z.regex(/^[0-9a-f]{64}$/))
const count = (min: number) => z.int().check(z.gte(min))

const metaSchema = z
  .object({
    v: z.literal(1),
    upload: uuid(),
    idx: count(0),
    count: count(1).check(z.lte(SYNC_MAX_CHUNKS)),
    size: count(1),
    checksum: sha256(),
    chunkSize: count(1),
    chunkChecksum: sha256(),
    deviceId: uuid(),
    baseVersion: z.nullable(count(1)),
    createdAt: count(0),
    edited: z.boolean(),
    reset: count(0),
    exclude: z.optional(z.string().check(z.regex(/^[0-9a-f]{16}$/))),
    reason: z.enum(SYNC_PUSH_REASONS),
  })
  .check(z.refine((meta) => meta.idx < meta.count && meta.chunkSize <= meta.size))

/** The metadata of a chunk, null when anything is wrong with it; `fixed` goes over what the request says. */
export function readMeta(header: string | null, fixed: Partial<SyncUploadMeta> = {}): SyncUploadMeta | null {
  try {
    return metaSchema.safeParse({ ...JSON.parse(header ?? ''), ...fixed }).data ?? null
  } catch {
    return null
  }
}

/**
 * The body when it has exactly `size` bytes, else null. Read by the runtime: a loop over the parts in JavaScript costs
 * more CPU than hashing them. Without a Content-Length it can be too long only at the cost of the page's own isolate.
 */
async function readBody(request: Request, size: number): Promise<ArrayBuffer | null> {
  if (Number(request.headers.get('Content-Length') ?? size) !== size) return null
  const bytes = await request.arrayBuffer()
  return bytes.byteLength === size ? bytes : null
}

/** The chunk's text when the body is what `meta` says, else null. */
async function readText(request: Request, meta: SyncUploadMeta): Promise<string | null> {
  const bytes = await readBody(request, meta.chunkSize)
  if (!bytes) return null
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  if (toHex(new Uint8Array(digest)) !== meta.chunkChecksum) return null
  try {
    // ignoreBOM keeps a U+FEFF at the start of the chunk: it is part of a string value.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

/** What became of a chunk. `retryAfter`: seconds until an upload can begin again. */
export type ChunkResult =
  | { ok: true; status: 200 | 201 | 202; body: SyncUploadResponse }
  | { ok: false; status: 400 | 404 | 409 | 412 | 413 | 429 | 503 | 507; error: string; retryAfter?: number }

const refused = (status: (ChunkResult & { ok: false })['status'], error: string): ChunkResult => ({
  ok: false,
  status,
  error,
})
const answer = (status: 200 | 201 | 202, body: SyncUploadResponse): ChunkResult => ({ ok: true, status, body })

/** Every chunk of one upload describes the same snapshot. */
const isSameUpload = (row: SnapshotRow, meta: SyncUploadMeta) =>
  row.checksum === meta.checksum &&
  row.size === meta.size &&
  row.chunks === meta.count &&
  row.deviceId === meta.deviceId &&
  row.baseVersion === meta.baseVersion

export async function handleUpload(visit: Visit): Promise<Response> {
  const { request, config } = visit
  const meta = readMeta(request.headers.get(SYNC_META_HEADER))
  if (!meta) return json(400, { v: 1, error: 'bad_meta' })
  const result = await receiveChunk(visit, meta)
  if (result.ok) return json(result.status, result.body)
  const { status, error, retryAfter } = result
  if (status === 404) return notFound(request, config.hubOrigin)
  return json(status, { v: 1, error }, retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) })
}

/** Checks the body of the request against `meta` and stores it, for a caller who may write the data of the page. */
export async function receiveChunk(
  { request, db, slug, now }: Pick<Visit, 'request' | 'db' | 'slug' | 'now'>,
  meta: SyncUploadMeta,
): Promise<ChunkResult> {
  if (meta.chunkSize > SYNC_CHUNK_MAX_BYTES || meta.size > SYNC_MAX_PAYLOAD_BYTES) return refused(413, 'too_large')
  const text = await readText(request, meta)
  if (text === null) return refused(400, 'bad_chunk')

  const page = await readSnapshots(db, slug, now)
  if (!page) return refused(404, 'not_found')
  // Its list is not the page's: the snapshot can hold what must never be uploaded, or lack what may be.
  if ((meta.exclude ?? '') !== page.exclude) return refused(SYNC_EXCLUDE_CHANGED_STATUS, 'exclude_changed')
  // The device has not heard yet that the page was reset: its data is the earlier page's, perhaps another customer's.
  if (meta.reset < page.reset) return refused(409, 'page_reset')
  const isLast = meta.idx === meta.count - 1
  const latest = page.complete[0]
  // 429 and 5xx: sync.js keeps the data on the device and tries again later.
  const overLimit = (count: number): ChunkResult | null => {
    const retryAfter = secondsToWait(page, count, now)
    return retryAfter === null ? null : { ok: false, status: 429, error: 'daily_limit', retryAfter }
  }
  const duplicateOf = async ({ id }: SnapshotRow) => {
    const refusal = meta.edited ? overLimit(1) : null
    if (refusal) return refusal
    if (meta.edited) await markEdited(db, id, meta.createdAt, now)
    return answer(200, { v: 1, id, duplicate: true })
  }
  const started = [...page.unfinished, ...page.complete].find((row) => row.upload === meta.upload)

  if (started && !isSameUpload(started, meta)) return refused(400, 'other_upload')
  // The same data as the latest snapshot: nothing is stored, whichever chunk this is.
  if (latest?.checksum === meta.checksum && (!started || started.completedAt !== null)) {
    return isLast ? duplicateOf(latest) : answer(202, { v: 1, received: meta.idx })
  }
  // A chunk sent again after its upload was completed, and then overtaken by a newer snapshot.
  if (started && started.completedAt !== null) {
    return isLast
      ? answer(201, { v: 1, id: started.id, previous: latest ? infoOf(latest) : null })
      : answer(202, { v: 1, received: meta.idx })
  }

  let start: Removal | null = null
  if (!started) {
    if (meta.idx > 0) return refused(409, 'unknown_upload')
    const refusal = overLimit(meta.count)
    if (refusal) return refusal
    start = makeRoom(page, meta.size, now)
    if (!start) return refused(507, 'no_space')
  }
  const { stored, completedId, previous } = await storeChunk(db, slug, { meta, text }, now, start)
  if (!stored) {
    // A chunk sent again: the same bytes are received once more, others at its place are refused.
    const same = await sentBefore(db, slug, meta, text)
    if (same !== null) return same ? answer(202, { v: 1, received: meta.idx }) : refused(409, 'other_chunk')
    // A new upload is in order by itself: another one has just taken the space or the last chunks of the day. The next
    // try learns which.
    return start ? refused(503, 'busy') : refused(409, 'out_of_order')
  }
  if (!isLast) return answer(202, { v: 1, received: meta.idx })
  if (completedId !== null) return answer(201, { v: 1, id: completedId, previous: previous && infoOf(previous) })
  // Another upload of the same data was completed since the check above.
  if (previous?.checksum === meta.checksum) return duplicateOf(previous)
  return refused(400, 'size_mismatch')
}
