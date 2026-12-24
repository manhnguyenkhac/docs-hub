// Contract between the page script sync.js (apps/gate/src/client) and the gate endpoints /__hub/sync/* (T5.2).
// docs/ARCHITECTURE.md §4.6 describes it in prose. Keep this file free of DOM types, non-erasable syntax and imports,
// except of files of @docs-hub/shared that import nothing themselves: it is bundled into the small page script sync.js
// (the index of @docs-hub/shared would pull in zod) and the e2e test double runs it directly with Node's type stripping.
import type { SyncExclude } from '@docs-hub/shared/sync-exclude'

export {
  SYNC_EXCLUDE_ATTRIBUTE,
  SYNC_EXCLUDE_MAX_PATTERN_LENGTH,
  SYNC_EXCLUDE_MAX_PATTERNS,
  type SyncExclude,
} from '@docs-hub/shared/sync-exclude'

export const SYNC_PROTOCOL_VERSION = 1

/**
 * Where prepare-site puts the built script (T3.1 injects `<script src>` with this path). Repeats `/${SYNC_SCRIPT_FILE}`
 * of @docs-hub/shared, whose file with it is not import-free; sync-protocol.test.ts keeps them equal.
 */
export const SYNC_SCRIPT_PATH = '/__hub/sync.js'
export const SYNC_STATE_PATH = '/__hub/sync/state'
/**
 * POST: one chunk of an upload (SYNC_META_HEADER). GET `?id=<snapshot id>&idx=<chunk index>`: 200 with the text of that
 * chunk exactly as it was uploaded (`text/plain;charset=UTF-8`, `Cache-Control: no-store`); 404 when the snapshot is
 * unknown, incomplete, of another page or pruned, or has no such chunk; 400 when `id` or `idx` is malformed. The client
 * joins the chunks and checks `size` and `checksum` before it touches any storage. A chunk can start with U+FEFF inside
 * a string value: decode chunks with `ignoreBOM: true`, or that character is lost and the checksum no longer matches.
 */
export const SYNC_SNAPSHOT_PATH = '/__hub/sync/snapshot'

/** Sent with value '1' on every sync request; the gate rejects sync requests without it (CSRF between pages). */
export const SYNC_MARKER_HEADER = 'X-Docs-Hub-Sync'
/** JSON-encoded SyncUploadMeta (ASCII only) on every snapshot chunk POST. */
export const SYNC_META_HEADER = 'X-Docs-Hub-Sync-Meta'

/**
 * Largest chunk body in bytes: the gate hashes, decodes and stores one chunk within its 10 ms of CPU. Measured in local
 * workerd, whose SHA-256 is much slower than in production: 9.4 ms for 250,000 bytes, 25 ms for 500,000.
 */
export const SYNC_CHUNK_MAX_BYTES = 250_000
/** Largest whole payload in UTF-8 bytes. */
export const SYNC_MAX_PAYLOAD_BYTES = 20_000_000
/** Largest chunk count (81); UTF-8 boundaries can shorten a chunk by up to 3 bytes. */
export const SYNC_MAX_CHUNKS = Math.ceil(SYNC_MAX_PAYLOAD_BYTES / (SYNC_CHUNK_MAX_BYTES - 3))
/**
 * Newest uploads the gate keeps per page. The latest snapshot is kept as well when it is an older upload, so `history`
 * of SyncStateResponse has one entry more at most: sync.js refuses a longer one.
 */
export const SYNC_KEEP_SNAPSHOTS = 30
/**
 * Of those, the newest snapshots without a change by the owner keep their place however many have one: what a device
 * that lost a conflict, or the copy that the hub has just replaced by an older one, may be the only copy of.
 */
export const SYNC_KEEP_UNEDITED = 3
/** Bytes of all snapshots of one page, unfinished uploads included. Above it the page's oldest ones make room. */
export const SYNC_PAGE_BUDGET_BYTES = 60_000_000
/** Browsers allow 64 KiB of keepalive body per document; stay below it with room for the page's own beacons. */
export const SYNC_KEEPALIVE_MAX_BYTES = 60_000

/**
 * IndexedDB database where sync.js keeps device metadata, and the localStorage key that exists only while a restore is
 * being written; never part of a snapshot.
 */
export const SYNC_META_DB = '__docs_hub_sync'
/** CustomEvent name dispatched on window with a SyncEventDetail. */
export const SYNC_EVENT = 'docs-hub:sync'

/**
 * With error `exclude_changed`, for GET state and POST snapshot: the page goes by another list of what is never uploaded
 * than the hub (SyncUploadMeta.exclude). A tab that was opened before the list changed, a deploy that has not finished
 * or has failed, or an old copy of the page from a service worker: any of them could send what the list now names.
 */
export const SYNC_EXCLUDE_CHANGED_STATUS = 412

/**
 * Status codes from POST /__hub/sync/snapshot that mean "sync is not available for this session": sync.js removes
 * its patches and never retries. Other upload failures (400, 409, 413, 429, 5xx, network errors…) are retried on the
 * next trigger; after a 429, which needs a `Retry-After` in seconds, no trigger sends anything until that time has
 * passed (without the header: one minute). GET /__hub/sync/state is stricter: any answer other than 200 with a valid
 * body, a network error or a 5xx (so also 408 or 429) turns sync off for the rest of the page session; the next page
 * open asks again.
 */
export const SYNC_DISABLED_STATUSES = [401, 403, 404, 405, 410, SYNC_EXCLUDE_CHANGED_STATUS] as const

/** deviceId format (lowercase UUID from crypto.randomUUID); sync.js, the gate and the state response all check it. */
export const SYNC_DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Always excluded: where well-known auth SDKs keep sessions and tokens (Firebase, Supabase, Auth0, Okta, Cognito/
 * Amplify, MSAL, oidc-client), so credentials never reach D1 or the backup repo. A page adds its own patterns with
 * SYNC_EXCLUDE_ATTRIBUTE (`syncExclude` of page.json); it cannot remove these.
 */
export const SYNC_DEFAULT_EXCLUDE: SyncExclude = {
  localStorage: [
    'firebase:authUser:*',
    'firebase:redirectUser:*',
    'sb-*-auth-token*',
    'supabase.auth.token',
    '@@auth0spajs@@*',
    'okta-token-storage*',
    'CognitoIdentityServiceProvider.*',
    'msal.*',
    '*-accesstoken-*',
    '*-refreshtoken-*',
    '*-idtoken-*',
    'oidc.user:*',
  ],
  indexedDB: ['firebaseLocalStorageDb', 'firebase-installations-database', 'firebase-messaging-database'],
}

// Which snapshot is the latest one (the gate decides, T5.2)
//
// latest = the completed snapshot of the page with the highest `created_at`; the highest `id` on a tie:
//   WHERE slug = ? AND completed_at IS NOT NULL ORDER BY created_at DESC, id DESC
// `createdAt` is when the user last changed the data, so "the newer change wins" is simply this order, and no upload
// needs a flag or a column that says whether it counts:
// - A device that lost a conflict uploads its state with a `createdAt` older than the winner's (reason 'archive'). It is
//   stored, listed, downloadable and pruned like any other snapshot, and can never become the latest.
// - An upload that arrives late (offline device, slow upload overtaken by a newer one) does not replace newer data.
// - The hub can make an older snapshot the latest again: it only raises its `created_at` to max(now, latest + 1). So
//   `latest` can have a lower id than the snapshot a device is based on, and a checksum the device has had before.
// The gate stores `created_at = min(createdAt, max(its own clock, created_at of the latest + 1))`: a device whose clock
// is ahead cannot block others, and an upload based on the latest always replaces it, even when the gate's clock differs
// between two requests. The client's half of that promise is SyncUploadMeta.createdAt. A copy that the hub has made the
// latest again counts as changed at its new time (D-70): only a change made later replaces it.
//
// Pruning goes by upload order, not by `created_at`: a losing version can have an old `created_at` and must not vanish
// the moment it was saved. Keep SYNC_KEEP_SNAPSHOTS completed snapshots: the one just stored, then those with a change
// the owner made (SyncUploadMeta.edited), then the highest `id`. So an app that saves by itself every minute never
// pushes a real change out of the history. The latest one is always kept, and so is the snapshot that the hub is copying
// to the backup repo (`kv_cache` key `backup:progress`, T5.4), or the copy would start over for ever on a page in
// constant use. That can make one row more than `history` may list: `history` never has more than
// SYNC_KEEP_SNAPSHOTS + 1 entries (31).
//
// Reset: when a page is removed or gets another customer, the hub deletes its snapshots and raises the page's marker
// (`reset` of SyncStateResponse). What a device still holds from before belongs to the earlier page: it may only be sent
// after the owner has said so on that device. The gate refuses anything else (SyncUploadMeta.reset).

/** 'archive': a losing version, uploaded only to keep it in the history. Informational: the gate treats all alike. */
export const SYNC_PUSH_REASONS = ['start', 'interval', 'hidden', 'pagehide', 'archive'] as const
export type SyncPushReason = (typeof SYNC_PUSH_REASONS)[number]

/** Metadata of one chunk POST. All chunks of one upload share `upload` and the whole-payload fields. */
export interface SyncUploadMeta {
  v: 1
  /** Random UUID shared by every chunk of one upload. */
  upload: string
  /** Chunk index, 0-based; chunks are sent in order. */
  idx: number
  /** Number of chunks of this upload (1..SYNC_MAX_CHUNKS). */
  count: number
  /** UTF-8 bytes of the whole payload. */
  size: number
  /** Lowercase SHA-256 hex of the whole payload: dedup and client-side checks only, the gate never recomputes it. */
  checksum: string
  /** Bytes of this chunk's body. */
  chunkSize: number
  /** Lowercase SHA-256 hex of this chunk's body: the gate verifies it within the request. */
  chunkChecksum: string
  deviceId: string
  /**
   * Id of the snapshot this data is based on (the one this device last pushed, restored or chose to replace). Null: none,
   * or that one is the latest and has to stay it.
   */
  baseVersion: number | null
  /**
   * When the user last changed this data, epoch milliseconds on the gate's clock (the device corrects its own clock with
   * `SyncStateResponse.now`), and always later than the `createdAt` of the snapshot it is based on. Data that differs
   * from its base without a change by the user (the app rewrote something while it started) gets exactly the base's
   * `createdAt` + 1, so it never beats a real change made on another device. For the same reason what an app creates on
   * a device without data starts at 1: anything below 1e12 is not a date and means that nobody has changed the data yet.
   */
  createdAt: number
  /**
   * It holds a change the owner made that no finished upload had, or data from before the first sync, of which nobody
   * knows. False when it only differs by what the app wrote by itself. Decides what is pruned first.
   */
  edited: boolean
  /** The `reset` this device goes by. An older one than the page's is refused with 409 `page_reset`. */
  reset: number
  /**
   * excludeFingerprint() of the page's own list (SYNC_EXCLUDE_ATTRIBUTE) that the snapshot was taken with; left out
   * without a list. Any other than the hub's is refused with SYNC_EXCLUDE_CHANGED_STATUS. GET state has the same as
   * `?exclude=`.
   */
  exclude?: string
  reason: SyncPushReason
}

/** One completed snapshot. */
export interface SyncSnapshotInfo {
  id: number
  /** `created_at` as stored: see SyncUploadMeta.createdAt. */
  createdAt: number
  checksum: string
  /** UTF-8 bytes of the whole payload. */
  size: number
  /** Number of chunks to download. */
  chunks: number
  deviceId: string
  /** The `baseVersion` it was uploaded with. */
  baseVersion: number | null
}

/** GET /__hub/sync/state → 200 for the owner. */
export interface SyncStateResponse {
  v: 1
  enabled: boolean
  /** The gate's clock when it answers, epoch milliseconds. */
  now: number
  /** Slug of the page, from the deployment bundle. */
  slug: string
  /** Origin of the hub (https, or http://localhost while developing), for the link to `<hubUrl>/pages/<slug>`. */
  hubUrl?: string
  /** The page's reset marker: larger after every reset, 0 when there was none. */
  reset: number
  latest: SyncSnapshotInfo | null
  /**
   * Every completed snapshot that is kept, `latest` included, in the order that defines `latest` (so `latest` is the
   * first one). Lets a device see whether the gate already has its data and whether `latest` was built on top of it.
   */
  history: SyncSnapshotInfo[]
}

/**
 * POST /__hub/sync/snapshot.
 * - 202: the chunk is stored and is not the last one.
 * - 201: the snapshot is complete. `previous` is the page's latest snapshot just before this one was completed (null when
 *   there was none), which tells the device whether another device had changed the data meanwhile.
 * - 200: the checksum equals that of the latest snapshot: nothing new is stored and `id` is the latest one's. Only the
 *   latest counts: going back to an older state is a new snapshot. With `edited`, the latest is marked as edited and its
 *   `created_at` is raised to what this upload would have got: both sides must agree on when the owner last changed it.
 */
export type SyncUploadResponse =
  | { v: 1; received: number }
  | { v: 1; id: number; previous: SyncSnapshotInfo | null }
  | { v: 1; id: number; duplicate: true }

/** JSON value produced by the snapshot codec (tagged objects carry a `$t` key). */
export type EncodedValue = null | boolean | number | string | EncodedValue[] | { [key: string]: EncodedValue }

/** Snapshot payload v1: the body of the chunks once joined. */
export interface SnapshotPayload {
  v: 1
  localStorage: [string, string][]
  indexedDB: DatabaseDump[]
}

export interface DatabaseDump {
  name: string
  version: number
  stores: StoreDump[]
}

export interface StoreDump {
  name: string
  keyPath: string | string[] | null
  autoIncrement: boolean
  indexes: IndexDump[]
  /** [primary key, value] pairs in key order, both encoded. */
  records: [EncodedValue, EncodedValue][]
}

export interface IndexDump {
  name: string
  keyPath: string | string[]
  unique: boolean
  multiEntry: boolean
}

/** Detail of the `docs-hub:sync` events, for tests and diagnostics. */
export type SyncEventDetail =
  | { type: 'enabled'; deviceId: string }
  | { type: 'disabled'; status: number }
  /** The gate has a newer snapshot, but this page load does not restore it (the next one does). */
  | { type: 'needs-restore'; latestId: number }
  /** The snapshot was downloaded and checked; the page reloads to write it. */
  | { type: 'restoring'; id: number; conflict: boolean }
  /** First event of the page load after a restore; `ok: false` when the device kept its own data. */
  | { type: 'restored'; ok: boolean; conflict: boolean }
  /** Both sides changed; `winner` is the side that is now the latest. */
  | { type: 'conflict'; winner: 'local' | 'remote' }
  | { type: 'prepared'; checksum: string; size: number; chunks: number; changed: boolean }
  | { type: 'pushed'; reason: SyncPushReason; id: number; duplicate: boolean; chunks: number; keepalive: boolean }
  | { type: 'unchanged'; reason: SyncPushReason }
  | { type: 'failed'; reason: SyncPushReason | null; status: number | null; error?: string }
  | { type: 'too-large'; size: number }
