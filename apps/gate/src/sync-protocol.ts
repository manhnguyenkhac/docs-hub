// Contract between the page script sync.js (apps/gate/src/client) and the gate endpoints /__hub/sync/* (T5.2).
// docs/ARCHITECTURE.md §4.6 describes it in prose. Keep this file free of imports, DOM types and non-erasable
// syntax: it is bundled into the small page script sync.js (an import of @docs-hub/shared would pull in zod) and
// the e2e test double runs it directly with Node's type stripping.

export const SYNC_PROTOCOL_VERSION = 1

/**
 * Where prepare-site puts the built script (T3.1 injects `<script src>` with this path). Repeats `/${SYNC_SCRIPT_FILE}`
 * of @docs-hub/shared because this file has no imports; sync-protocol.test.ts keeps them equal.
 */
export const SYNC_SCRIPT_PATH = '/__hub/sync.js'
export const SYNC_STATE_PATH = '/__hub/sync/state'
export const SYNC_SNAPSHOT_PATH = '/__hub/sync/snapshot'

/** Sent with value '1' on every sync request; the gate rejects sync requests without it (CSRF between pages). */
export const SYNC_MARKER_HEADER = 'X-Docs-Hub-Sync'
/** JSON-encoded SyncUploadMeta (ASCII only) on every snapshot chunk POST. */
export const SYNC_META_HEADER = 'X-Docs-Hub-Sync-Meta'

/** Largest chunk body in bytes (D-13: a D1 row stays under 2 MB). */
export const SYNC_CHUNK_MAX_BYTES = 1_900_000
/** Largest whole payload in UTF-8 bytes. */
export const SYNC_MAX_PAYLOAD_BYTES = 20_000_000
/** Largest chunk count; UTF-8 boundaries can shorten a chunk by up to 3 bytes. */
export const SYNC_MAX_CHUNKS = 11
/** Browsers allow 64 KiB of keepalive body per document; stay below it with room for the page's own beacons. */
export const SYNC_KEEPALIVE_MAX_BYTES = 60_000

/** IndexedDB database where sync.js keeps device metadata; never part of a snapshot. */
export const SYNC_META_DB = '__docs_hub_sync'
/** CustomEvent name dispatched on window with a SyncEventDetail. */
export const SYNC_EVENT = 'docs-hub:sync'

/**
 * Status codes from POST /__hub/sync/snapshot that mean "sync is not available for this session": sync.js removes
 * its patches and never retries. Other upload failures (400, 409, 413, 429, 5xx, network errors…) are retried on the
 * next trigger. GET /__hub/sync/state is stricter: any answer other than 200 with a valid body, a network error or
 * a 5xx (so also 408 or 429) turns sync off for the rest of the page session; the next page open asks again.
 */
export const SYNC_DISABLED_STATUSES = [401, 403, 404, 405, 410] as const

/** deviceId format (lowercase UUID from crypto.randomUUID); sync.js, the gate and the state response all check it. */
export const SYNC_DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Storage that is never part of a snapshot. Patterns are globs where `*` matches any run of characters and every
 * other character matches itself, case-sensitive.
 */
export interface SyncExclude {
  /** localStorage key patterns. */
  localStorage: string[]
  /** IndexedDB database name patterns. */
  indexedDB: string[]
}

/**
 * Always excluded: where well-known auth SDKs keep sessions and tokens (Firebase, Supabase, Auth0, Okta, Cognito/
 * Amplify, MSAL, oidc-client), so credentials never reach D1 or the backup repo. A page adds its own patterns with
 * SYNC_EXCLUDE_ATTRIBUTE; it cannot remove these.
 */
export const SYNC_DEFAULT_EXCLUDE: SyncExclude = {
  localStorage: [
    'firebase:authUser:*',
    'firebase:redirectUser:*',
    'sb-*-auth-token*',
    '@@auth0spajs@@*',
    'okta-token-storage*',
    'CognitoIdentityServiceProvider.*',
    'msal.*',
    '*-accesstoken-*',
    '*-refreshtoken-*',
    '*-idtoken-*',
    'oidc.user:*',
  ],
  indexedDB: ['firebaseLocalStorageDb'],
}

/**
 * Attribute of the injected `<script src="/__hub/sync.js">` with the page's own exclusions: JSON
 * `{"localStorage":[…],"indexedDB":[…]}` (both optional). prepare-site writes it from page.json. When the attribute
 * is present but invalid, sync.js does not run at all (fail closed).
 */
export const SYNC_EXCLUDE_ATTRIBUTE = 'data-sync-exclude'
/** Limits of SYNC_EXCLUDE_ATTRIBUTE: patterns per list and characters per pattern. */
export const SYNC_EXCLUDE_MAX_PATTERNS = 50
export const SYNC_EXCLUDE_MAX_PATTERN_LENGTH = 200

export const SYNC_PUSH_REASONS = ['start', 'interval', 'hidden', 'pagehide'] as const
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
  /** Id of the snapshot this device last pushed or restored, null when it never synced. */
  baseVersion: number | null
  /** When the snapshot was taken on the device, epoch milliseconds. */
  createdAt: number
  reason: SyncPushReason
}

export interface SyncSnapshotInfo {
  id: number
  /** Device time of the snapshot, epoch milliseconds. */
  createdAt: number
  checksum: string
  size: number
  deviceId: string
}

/** GET /__hub/sync/state → 200 for the owner. */
export interface SyncStateResponse {
  v: 1
  enabled: boolean
  latest: SyncSnapshotInfo | null
}

/** POST /__hub/sync/snapshot: 202 for a chunk that is not the last, 201 for a stored snapshot, 200 for a duplicate. */
export type SyncUploadResponse = { v: 1; received: number } | { v: 1; id: number; duplicate?: true }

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
  | { type: 'needs-restore'; latestId: number }
  | { type: 'prepared'; checksum: string; size: number; chunks: number; changed: boolean }
  | { type: 'pushed'; reason: SyncPushReason; id: number; duplicate: boolean; chunks: number; keepalive: boolean }
  | { type: 'unchanged'; reason: SyncPushReason }
  | { type: 'failed'; reason: SyncPushReason | null; status: number | null; error?: string }
  | { type: 'too-large'; size: number }
