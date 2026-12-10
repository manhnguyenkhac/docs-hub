// HTTP side of sync.js: the state check and the chunked snapshot upload (docs/ARCHITECTURE.md §4.6).
// No zod here (D-45): responses are checked by hand so the injected script stays small and CSP-friendly.
import {
  SYNC_DEVICE_ID_PATTERN,
  SYNC_DISABLED_STATUSES,
  SYNC_KEEPALIVE_MAX_BYTES,
  SYNC_MARKER_HEADER,
  SYNC_META_HEADER,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
  type SyncPushReason,
  type SyncSnapshotInfo,
  type SyncUploadMeta,
} from '../sync-protocol'
import type { PreparedSnapshot } from './payload'

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

export interface SyncState {
  enabled: boolean
  latest: SyncSnapshotInfo | null
}

export type UploadResult =
  | { ok: true; id: number; duplicate: boolean }
  | { ok: false; status: number; disable: boolean }

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Strict check of the GET /__hub/sync/state body; null when it does not match the contract. */
export function parseSyncState(json: unknown): SyncState | null {
  if (!isRecord(json) || json.v !== 1 || typeof json.enabled !== 'boolean') return null
  const latest = json.latest
  if (latest === null) return { enabled: json.enabled, latest: null }
  if (
    !isRecord(latest) ||
    !isId(latest.id) ||
    !nonEmpty(latest.checksum) ||
    typeof latest.deviceId !== 'string' ||
    !SYNC_DEVICE_ID_PATTERN.test(latest.deviceId) ||
    typeof latest.createdAt !== 'number' ||
    !Number.isFinite(latest.createdAt) ||
    typeof latest.size !== 'number' ||
    !Number.isFinite(latest.size) ||
    latest.size < 0
  ) {
    return null
  }
  return {
    enabled: json.enabled,
    latest: {
      id: latest.id,
      createdAt: latest.createdAt,
      checksum: latest.checksum,
      size: latest.size,
      deviceId: latest.deviceId,
    },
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

export async function fetchSyncState(fetchFn: FetchFn = fetch): Promise<{ status: number; state: SyncState | null }> {
  let response: Response
  try {
    response = await fetchFn(`${SYNC_STATE_PATH}?t=${Date.now()}`, {
      method: 'GET',
      headers: { [SYNC_MARKER_HEADER]: '1' },
      cache: 'no-store',
      credentials: 'same-origin',
    })
  } catch {
    return { status: 0, state: null }
  }
  if (!response.ok) return { status: response.status, state: null }
  try {
    return { status: response.status, state: parseSyncState(await response.json()) }
  } catch {
    return { status: response.status, state: null }
  }
}

/** keepalive survives page unload but is capped at 64 KiB per document, so only small one-chunk snapshots use it. */
export function canKeepalive(snap: PreparedSnapshot): boolean {
  return snap.chunks.length === 1 && snap.size <= SYNC_KEEPALIVE_MAX_BYTES
}

function postChunk(fetchFn: FetchFn, body: Uint8Array, meta: SyncUploadMeta, keepalive: boolean): Promise<Response> {
  return fetchFn(SYNC_SNAPSHOT_PATH, {
    method: 'POST',
    headers: {
      [SYNC_MARKER_HEADER]: '1',
      [SYNC_META_HEADER]: JSON.stringify(meta),
      'Content-Type': 'text/plain;charset=UTF-8',
    },
    body: body as Uint8Array<ArrayBuffer>,
    cache: 'no-store',
    credentials: 'same-origin',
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
  ids: { deviceId: string; baseVersion: number | null },
  opts: { reason: SyncPushReason; keepalive: boolean; uploadId?: string },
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
      if (response.status !== 202) return failure(response.status)
      continue
    }
    if (response.status !== 201 && response.status !== 200) return failure(response.status)
    let json: unknown
    try {
      json = await response.json()
    } catch {
      return { ok: false, status: response.status, disable: false }
    }
    if (!isRecord(json) || json.v !== 1 || !isId(json.id)) return { ok: false, status: response.status, disable: false }
    return { ok: true, id: json.id, duplicate: response.status === 200 && json.duplicate === true }
  }
  return { ok: false, status: 0, disable: false }
}

/** 401/403/404/405/410 turn sync off; other failures (400, 409, 413, 429, 5xx, …) are retried on the next trigger. */
function failure(status: number): UploadResult {
  return { ok: false, status, disable: (SYNC_DISABLED_STATUSES as readonly number[]).includes(status) }
}
