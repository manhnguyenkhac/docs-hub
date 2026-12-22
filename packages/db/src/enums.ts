// Allowed values of the enum-like TEXT columns (docs/ARCHITECTURE.md §5). They are checked in TypeScript and with
// zod at the boundary, never with SQL CHECK constraints (D-41). No drizzle import: drizzle-kit loads this file.

/** Access level of a page (`page_access.visibility`, D-20); `gone` is a page taken down: the gate answers 410 (T4.6). */
export const PAGE_VISIBILITIES = ['private', 'password', 'link', 'public', 'gone'] as const
export type PageVisibility = (typeof PAGE_VISIBILITIES)[number]

/** Where a page version came from (`page_versions.source`). */
export const VERSION_SOURCES = ['hub', 'push', 'import', 'app-build'] as const
export type VersionSource = (typeof VERSION_SOURCES)[number]

/** Deploy state of a page version (`page_versions.deploy_status`). */
export const DEPLOY_STATUSES = ['pending', 'live', 'failed'] as const
export type DeployStatus = (typeof DEPLOY_STATUSES)[number]

/** How a request to a non-public page was let in, or `denied` (`access_log.kind`). */
export const ACCESS_KINDS = ['owner', 'password', 'link', 'denied'] as const
export type AccessKind = (typeof ACCESS_KINDS)[number]

/** Handling state of a GitHub webhook delivery (`webhook_deliveries.status`); only `failed` ones run again. */
export const WEBHOOK_DELIVERY_STATUSES = ['done', 'failed'] as const
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number]

/** Scopes an API token can carry (`api_tokens.scopes`). */
export const API_TOKEN_SCOPES = ['pages:write', 'deploys:report', 'sync:import', 'backup:read'] as const
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number]
