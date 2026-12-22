// HTTP side of sync.js: the state check and the chunked snapshot upload and download (docs/ARCHITECTURE.md §4.6).
// No zod here (D-45): responses are checked by hand so the injected script stays small and CSP-friendly.
import {
  SYNC_DEVICE_ID_PATTERN,
  SYNC_DISABLED_STATUSES,
  SYNC_KEEP_SNAPSHOTS,
  SYNC_KEEPALIVE_MAX_BYTES,
  SYNC_MARKER_HEADER,
  SYNC_MAX_CHUNKS,
  SYNC_MAX_PAYLOAD_BYTES,
  SYNC_META_HEADER,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
  type SyncPushReason,
  type SyncSnapshotInfo,
  type SyncUploadMeta,
} from '../sync-protocol'
import { isRecord } from './codec'
import { joinChunks, type PreparedSnapshot, sha256Hex } from './payload'

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

export interface SyncState {
  enabled: boolean
  /** How far the gate's clock is ahead of this device's, milliseconds; 0 when they can agree. */
  skew: number
  /** The page's screen in the hub; null when the gate did not say where the hub is. */
  hubPage: string | null
  /** SyncStateResponse.reset. */
  reset: number
  latest: SyncSnapshotInfo | null
  history: SyncSnapshotInfo[]
}

export type UploadResult =
  /** `previous`: the page's latest snapshot before this one; null when there was none or nothing new was stored. */
  | { ok: true; id: number; duplicate: boolean; previous: SyncSnapshotInfo | null }
  /** `retryAfterMs`: how long the gate takes no more uploads (429). */
  | { ok: false; status: number; disable: boolean; retryAfterMs?: number }

/** Who sends a snapshot and what its data is based on (SyncUploadMeta). */
export interface UploadIds {
  deviceId: string
  baseVersion: number | null
  reset: number
}

/** After a 429 that does not say how long to wait. */
const RETRY_AFTER_DEFAULT_MS = 60_000

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

const isCount = (value: unknown, max: number): value is number => isId(value) && value <= max

/** Strict check of one SyncSnapshotInfo; null when it does not match the contract. */
function parseSnapshotInfo(value: unknown): SyncSnapshotInfo | null {
  if (
    !isRecord(value) ||
    !isId(value.id) ||
    !nonEmpty(value.checksum) ||
    typeof value.deviceId !== 'string' ||
    !SYNC_DEVICE_ID_PATTERN.test(value.deviceId) ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    !isCount(value.size, SYNC_MAX_PAYLOAD_BYTES) ||
    !isCount(value.chunks, SYNC_MAX_CHUNKS) ||
    !(value.baseVersion === null || isId(value.baseVersion))
  ) {
    return null
  }
  const { id, createdAt, checksum, size, chunks, deviceId, baseVersion } = value
  return { id, createdAt, checksum, size, chunks, deviceId, baseVersion }
}

/** `<hub origin>/pages/<slug>`, or null: a notice without a link is better than a link to somewhere else. */
export function hubPageUrl(hubUrl: unknown, slug: unknown): string | null {
  if (!nonEmpty(hubUrl) || !nonEmpty(slug)) return null
  try {
    const url = new URL(hubUrl)
    const trusted = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')
    return trusted && url.origin === hubUrl ? `${hubUrl}/pages/${encodeURIComponent(slug)}` : null
  } catch {
    return null
  }
}

/**
 * The gate read its clock between our question and its answer. Only a time outside that window proves that the clocks
 * differ: taking the delay of a slow network for a wrong clock would swap the order of changes on two devices.
 */
export function clockSkew(gateNow: number, sent: number, received: number): number {
  return gateNow < sent ? gateNow - sent : Math.max(gateNow - received, 0)
}

/**
 * Strict check of the GET /__hub/sync/state body; null when it does not match the contract. `sent` and `received`: when
 * the request left and the answer arrived, on this device's clock.
 */
export function parseSyncState(json: unknown, sent: number, received: number): SyncState | null {
  if (!isRecord(json) || json.v !== 1 || typeof json.enabled !== 'boolean') return null
  if (!json.enabled) return { enabled: false, skew: 0, hubPage: null, reset: 0, latest: null, history: [] }
  const { now, history, reset } = json
  if (
    !(reset === 0 || isId(reset)) ||
    !isId(now) ||
    !Array.isArray(history) ||
    history.length > SYNC_KEEP_SNAPSHOTS + 1
  )
    return null
  const infos = history.map(parseSnapshotInfo)
  const latest = json.latest === null ? null : parseSnapshotInfo(json.latest)
  if (infos.includes(null) || (json.latest !== null && !latest)) return null
  return {
    enabled: true,
    skew: clockSkew(now, sent, received),
    hubPage: hubPageUrl(json.hubUrl, json.slug),
    reset,
    latest,
    history: infos as SyncSnapshotInfo[],
  }
}

/**
 * For GET /__hub/sync/state: network errors and 5xx are worth retrying; any other non-2xx answer (401, 403, 404,
 * 405, 410, but also 408 or 429) means the endpoints are not there for this session, so sync turns itself off until
 * the next page open (owner decision for D-45: retry only network errors and 5xx). Uploads use `failure()` below.
 */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status >= 500
}

/** Every request to the gate. It starts at once, without waiting for anything. */
function ask(fetchFn: FetchFn, url: string, init: RequestInit = {}): Promise<Response> {
  const headers = { [SYNC_MARKER_HEADER]: '1', ...init.headers }
  return fetchFn(url, { ...init, headers, cache: 'no-store', credentials: 'same-origin' })
}

/** `exclude`: SyncUploadMeta.exclude, empty without a list. */
export async function fetchSyncState(
  fetchFn: FetchFn = fetch,
  exclude = '',
): Promise<{ status: number; state: SyncState | null }> {
  let response: Response
  const sent = Date.now()
  try {
    response = await ask(fetchFn, `${SYNC_STATE_PATH}?t=${sent}${exclude && `&exclude=${exclude}`}`)
  } catch {
    return { status: 0, state: null }
  }
  if (!response.ok) return { status: response.status, state: null }
  const received = Date.now()
  try {
    return { status: response.status, state: parseSyncState(await response.json(), sent, received) }
  } catch {
    return { status: response.status, state: null }
  }
}

/** Downloads a snapshot; rejects unless every chunk arrived and the whole matches its size and checksum. */
export async function downloadSnapshot(fetchFn: FetchFn, info: SyncSnapshotInfo): Promise<Uint8Array[]> {
  const chunks = await Promise.all(
    Array.from({ length: info.chunks }, async (_, idx) => {
      const response = await ask(fetchFn, `${SYNC_SNAPSHOT_PATH}?id=${info.id}&idx=${idx}`)
      if (response.status !== 200) throw new Error(`snapshot download failed (${response.status})`)
      return new Uint8Array(await response.arrayBuffer())
    }),
  )
  const bytes = joinChunks(chunks)
  if (bytes.byteLength !== info.size || (await sha256Hex(bytes)) !== info.checksum) {
    throw new Error('the downloaded snapshot does not match its checksum')
  }
  return chunks
}

/** keepalive survives page unload but is capped at 64 KiB per document, so only small one-chunk snapshots use it. */
export function canKeepalive(snap: PreparedSnapshot): boolean {
  return snap.chunks.length === 1 && snap.size <= SYNC_KEEPALIVE_MAX_BYTES
}

function postChunk(fetchFn: FetchFn, body: Uint8Array, meta: SyncUploadMeta, keepalive: boolean): Promise<Response> {
  return ask(fetchFn, SYNC_SNAPSHOT_PATH, {
    method: 'POST',
    headers: { [SYNC_META_HEADER]: JSON.stringify(meta), 'Content-Type': 'text/plain;charset=UTF-8' },
    body: body as Uint8Array<ArrayBuffer>,
    keepalive,
  })
}

/**
 * Uploads a prepared snapshot, one POST per chunk in order. The first fetch starts synchronously (no await
 * before it), so a pagehide handler can rely on the request being issued.
 */
export async function uploadSnapshot(
  fetchFn: FetchFn,
  snap: PreparedSnapshot,
  ids: UploadIds,
  opts: { reason: SyncPushReason; keepalive: boolean; uploadId?: string; exclude?: string },
): Promise<UploadResult> {
  const upload = opts.uploadId ?? crypto.randomUUID()
  const keepalive = opts.keepalive && canKeepalive(snap)
  const count = snap.chunks.length
  for (let idx = 0; idx < count; idx++) {
    const body = snap.chunks[idx] as Uint8Array
    const meta: SyncUploadMeta = {
      v: 1,
      upload,
      idx,
      count,
      size: snap.size,
      checksum: snap.checksum,
      chunkSize: body.byteLength,
      chunkChecksum: snap.chunkChecksums[idx] ?? '',
      deviceId: ids.deviceId,
      baseVersion: ids.baseVersion,
      createdAt: snap.createdAt,
      edited: snap.edited === true,
      reset: ids.reset,
      ...(opts.exclude && { exclude: opts.exclude }),
      reason: opts.reason,
    }
    let response: Response
    try {
      try {
        response = await postChunk(fetchFn, body, meta, keepalive)
      } catch (error) {
        // A keepalive request over the browser's quota fails with a TypeError: try once as a normal request.
        if (!keepalive || !(error instanceof TypeError)) throw error
        response = await postChunk(fetchFn, body, meta, false)
      }
    } catch {
      return { ok: false, status: 0, disable: false }
    }
    const last = idx === count - 1
    if (!last) {
      if (response.status !== 202) return failure(response)
      continue
    }
    if (response.status !== 201 && response.status !== 200) return failure(response)
    const json: unknown = await response.json().catch(() => null)
    if (isRecord(json) && json.v === 1 && isId(json.id)) {
      const duplicate = response.status === 200 && json.duplicate === true
      const previous = duplicate || json.previous === null ? null : parseSnapshotInfo(json.previous)
      if (duplicate || json.previous === null || previous) return { ok: true, id: json.id, duplicate, previous }
    }
    return { ok: false, status: response.status, disable: false }
  }
  return { ok: false, status: 0, disable: false }
}

/** SYNC_DISABLED_STATUSES turn sync off; other failures (400, 409, 413, 429, 5xx, …) are retried on the next trigger. */
function failure({ status, headers }: Response): UploadResult {
  const disable = (SYNC_DISABLED_STATUSES as readonly number[]).includes(status)
  if (status !== 429) return { ok: false, status, disable }
  const seconds = Number(headers.get('Retry-After'))
  return { ok: false, status, disable, retryAfterMs: seconds > 0 ? seconds * 1_000 : RETRY_AFTER_DEFAULT_MS }
}
