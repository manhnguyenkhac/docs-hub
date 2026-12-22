// Drizzle schema for the D1 database `docs-hub-db` (docs/ARCHITECTURE.md §5, conventions in D-41).
// Change tables only here, then generate the SQL: `npm run db:generate -w @docs-hub/db -- --name <change>`.
// - SQL columns are snake_case, TypeScript keys camelCase (Better Auth's adapter reads the keys).
// - Instants are INTEGER epoch milliseconds (`timestamp_ms`, a Date in code); `verified_at` is a YYYY-MM-DD date.
// - Enum columns are plain TEXT typed from ./enums.ts: no SQL CHECK, values are validated with zod at the boundary.
// - Domain tables are linked by slug without foreign keys; only Better Auth's session/account → user keep theirs.
//   So deleting a page must clean up its slug's rows itself, in one db.batch (D-41: slug reuse rule).
// This module must export tables only: tests and the Better Auth schema check iterate over its exports.
import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { ACCESS_KINDS, type ApiTokenScope, DEPLOY_STATUSES, PAGE_VISIBILITIES, VERSION_SOURCES } from './enums.ts'

/** Current time in epoch milliseconds; the same SQLite default Better Auth generates. */
const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`

/** An instant stored as INTEGER epoch milliseconds and read as a Date. */
const instant = <TName extends string>(name: TName) => integer(name, { mode: 'timestamp_ms' })
const createdAt = () => instant('created_at').notNull().default(nowMs)
const updatedAt = () =>
  instant('updated_at')
    .notNull()
    .default(nowMs)
    .$onUpdate(() => new Date())

// --- Better Auth 1.7 core tables (GitHub login only; D-19). Keys must match Better Auth's field names. ---

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: instant('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_user_id_idx').on(t.userId)],
)

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // Always NULL: the hub blanks the OAuth tokens before every write and keeps encryptOAuthTokens on as a second
    // line (D-41, D-47). This D1 is shared with the gate, which has no BETTER_AUTH_SECRET.
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: instant('access_token_expires_at'),
    refreshTokenExpiresAt: instant('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('account_user_id_idx').on(t.userId)],
)

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: instant('expires_at').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
)

// --- Catalog and versions ---

/** Mirror of each page's `page.json` (the content repo is the source of truth). */
export const pages = sqliteTable('pages', {
  slug: text('slug').primaryKey(),
  title: text('title').notNull(),
  type: text('type').notNull(),
  project: text('project').notNull(),
  customer: text('customer'),
  status: text('status').notNull(),
  summary: text('summary'),
  tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
  appliesTo: text('applies_to'),
  /** Calendar date `YYYY-MM-DD`, as written in page.json. */
  verifiedAt: text('verified_at'),
  /** Accent-folded text for search (viFold). */
  searchText: text('search_text').notNull().default(''),
  entry: text('entry').notNull().default('index.html'),
  spa: integer('spa', { mode: 'boolean' }).notNull().default(false),
  sync: integer('sync', { mode: 'boolean' }).notNull().default(false),
  /** `page_versions.id` of the newest commit seen on `main` (no foreign key, D-41). */
  currentVersionId: integer('current_version_id'),
  updatedAt: updatedAt(),
})

/**
 * Access rule of a page (D-20). The daily access.json of the backup has the level, never hashes or tokens (D-68).
 * A page without a row here is private: readers must fail closed and never treat a missing row as open (D-41).
 */
export const pageAccess = sqliteTable('page_access', {
  slug: text('slug').primaryKey(),
  visibility: text('visibility', { enum: PAGE_VISIBILITIES }).notNull().default('private'),
  passwordHash: text('password_hash'),
  passwordSalt: text('password_salt'),
  /** Bumped when the password changes so older access cookies stop working. */
  credVersion: integer('cred_version').notNull().default(1),
  updatedAt: updatedAt(),
})

export const pageVersions = sqliteTable(
  'page_versions',
  {
    // AUTOINCREMENT: an id is never reused after a delete, so `pages.current_version_id` cannot point at a new row.
    id: integer('id').primaryKey({ autoIncrement: true }),
    slug: text('slug').notNull(),
    commitSha: text('commit_sha').notNull(),
    treeSha: text('tree_sha'),
    message: text('message').notNull().default(''),
    source: text('source', { enum: VERSION_SOURCES }).notNull(),
    deployStatus: text('deploy_status', { enum: DEPLOY_STATUSES }).notNull().default('pending'),
    deploymentId: text('deployment_id'),
    deployUrl: text('deploy_url'),
    fileCount: integer('file_count'),
    totalBytes: integer('total_bytes'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('page_versions_slug_commit_uq').on(t.slug, t.commitSha)],
)

// --- Gate: share links, owner grants, password attempts, access log ---

/** Expiring share links. Only the SHA-256 of the token is stored. */
export const shareLinks = sqliteTable(
  'share_links',
  {
    id: integer('id').primaryKey(),
    slug: text('slug').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull().default(''),
    expiresAt: instant('expires_at').notNull(),
    revokedAt: instant('revoked_at'),
    lastUsedAt: instant('last_used_at'),
    useCount: integer('use_count').notNull().default(0),
  },
  (t) => [index('share_links_slug_idx').on(t.slug)],
)

/** `jti` of owner grants already used, kept until they expire. */
export const usedGrants = sqliteTable('used_grants', {
  jti: text('jti').primaryKey(),
  expiresAt: instant('expires_at').notNull(),
})

/**
 * Fixed-window counters, e.g. password attempts per (slug, IP hash). `sync:day` counts the chunks stored in a UTC day;
 * the cron must keep a row for at least a day after `window_start`.
 */
export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: instant('window_start').notNull(),
  count: integer('count').notNull().default(0),
})

/** Gate access log, kept 180 days (purged by `at`). */
export const accessLog = sqliteTable(
  'access_log',
  {
    id: integer('id').primaryKey(),
    slug: text('slug').notNull(),
    at: instant('at').notNull().default(nowMs),
    kind: text('kind', { enum: ACCESS_KINDS }).notNull(),
    /** HMAC-SHA256 of the client IP with a secret key, never a bare hash (an IPv4 hash is reversible). */
    ipHash: text('ip_hash'),
    /** URL pathname only, never the query string: `?k=` carries a share token. */
    path: text('path').notNull(),
  },
  (t) => [index('access_log_at_idx').on(t.at), index('access_log_slug_at_idx').on(t.slug, t.at)],
)

/** Scoped API tokens for the CLI and workflows. Only the SHA-256 of the token is stored. */
export const apiTokens = sqliteTable('api_tokens', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  scopes: text('scopes', { mode: 'json' }).$type<ApiTokenScope[]>().notNull(),
  lastUsedAt: instant('last_used_at'),
  revokedAt: instant('revoked_at'),
})

// --- App data sync (sync.js → gate) ---

/**
 * One snapshot of a page's localStorage + IndexedDB, uploaded in chunks over several requests.
 * Only rows with `completedAt` set count as a snapshot; unfinished uploads are never served as the latest.
 */
export const syncSnapshots = sqliteTable(
  'sync_snapshots',
  {
    /** AUTOINCREMENT: a pruned snapshot's id is never reused, so stale chunks or `base_version` cannot match a new one. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Id the client sends with every chunk of one upload (a UUID), unique per page: look it up with the slug. */
    uploadId: text('upload_id').notNull(),
    slug: text('slug').notNull(),
    deviceId: text('device_id').notNull(),
    /** `id` of the snapshot the device last synced from; NULL for a device's first upload. */
    baseVersion: integer('base_version'),
    /** UTF-8 bytes of the whole payload. */
    size: integer('size').notNull(),
    /** SHA-256 hex of the whole payload, computed by the client (dedup and restore check). */
    checksum: text('checksum').notNull(),
    chunkCount: integer('chunk_count').notNull(),
    /** When the owner last changed the data, never later than the gate's clock allows; the newer one wins a conflict. */
    createdAt: instant('created_at').notNull(),
    /** When the gate stored the first chunk (server clock), to drop abandoned uploads. */
    receivedAt: instant('received_at').notNull().default(nowMs),
    /** When the gate stored the last chunk (server clock); NULL while the upload is unfinished. */
    completedAt: instant('completed_at'),
    backedUpAt: instant('backed_up_at'),
    /** It holds a change the owner made; the others, with only what the app wrote by itself, are pruned first. */
    edited: integer('edited', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    uniqueIndex('sync_snapshots_slug_upload_uq').on(t.slug, t.uploadId),
    index('sync_snapshots_slug_completed_idx').on(t.slug, t.completedAt),
  ],
)

/** Payload of a snapshot, split on UTF-8 boundaries into chunks of at most 250,000 bytes (one gate request each). */
export const syncChunks = sqliteTable(
  'sync_chunks',
  {
    snapshotId: integer('snapshot_id').notNull(),
    idx: integer('idx').notNull(),
    data: text('data').notNull(),
  },
  (t) => [primaryKey({ columns: [t.snapshotId, t.idx] })],
)

// --- Hub internals ---

/** GitHub webhook deliveries already seen, by the signature of their body (D-48): a redelivery is not processed twice. */
export const webhookDeliveries = sqliteTable('webhook_deliveries', {
  deliveryId: text('delivery_id').primaryKey(),
  event: text('event').notNull(),
  receivedAt: instant('received_at').notNull().default(nowMs),
  status: text('status').notNull(),
})

/** Small cached values: the GitHub App installation token, the cron pointer. */
export const kvCache = sqliteTable('kv_cache', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  /** NULL means the entry never expires (e.g. the cron pointer). */
  expiresAt: instant('expires_at'),
})
