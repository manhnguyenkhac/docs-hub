import { z } from 'zod'
import type { CatalogDeployStatus } from './catalog.ts'
import { type PageMeta, PageMetaSchema } from './page-meta.ts'
import { CustomerChangeSchema, DeleteCopiesForSchema, ShownCustomerSchema } from './publish.ts'

// Contract of the page content API (T4.3–T4.6). All of it needs the owner's session or an API token of scope
// `pages:write`:
//   GET  /api/pages/:slug/meta                     → PageMetaResponse (page.json at the tip of the content repo)
//   PUT  /api/pages/:slug/meta                     UpdateMeta → CommitResponse (409 page_changed)
//   GET  /api/pages/:slug/versions?page=<n>        → VersionsResponse
//   GET  /api/pages/:slug/versions/:commit/files   → GitHub's tree of pages/<slug> at that commit (GitTreeSchema)
//   GET  /api/blobs/:sha                           → raw bytes; always an attachment of application/octet-stream
//   POST /api/pages/:slug/restore                  Restore → CommitResponse
// Writes answer 503 github_not_configured, 502 github_error and 429 github_busy (with Retry-After) when GitHub does.
// Other errors: 404 page_not_found, version_not_found (also a commit outside `main`), blob_not_found; 409 page_changed,
// head_moved, commit_refused, customer_change_required, copies_deletion_required and too_many_exclusions (as in
// publish.ts), already_current, invalid_meta and invalid_version (page.json there is missing or broken); 400 bad_request and invalid_site (with `error.problems`, when an edit of `entry`, `spa` or `sync`
// does not fit the files).

const Sha = z.string().regex(/^[0-9a-f]{40}$/)

/** Trailer on every commit the hub makes, so a version made from the hub is told apart from a desktop push. */
export const SOURCE_TRAILER = 'Docs-Hub-Source'

/** Mirrors VERSION_SOURCES of `@docs-hub/db`; the Worker checks at compile time that they stay equal. */
export type CatalogVersionSource = 'hub' | 'push' | 'import' | 'app-build'

export interface PageMetaResponse {
  meta: PageMeta
  /**
   * Names in force that `syncExclude` of page.json lacks, as after a `git push` that forgot them (keptExclusions). The
   * page does not sync until page.json has them again: every version that the hub makes puts them back.
   */
  missingExclusions?: string[] | undefined
  /**
   * page.json has a `syncExclude` that the hub has no note of: `kv_cache` was emptied and the next run of the catalog has
   * not repaired it yet, or a push has just added the list to a page that never synced. The hub cannot tell which names
   * its copies were made without, so `deleteCopiesFor` needs every name.
   */
  isListUnknown?: true | undefined
  /** The hub keeps copies of the page's data: a longer `syncExclude` deletes them, so it needs `deleteCopiesFor`. */
  hasCopies?: true | undefined
  /** Tip of the content repo the page.json was read at. */
  commit: string
  /** Tree SHA of `pages/<slug>` there: send it back as `baseTree` so an edit never overwrites an unseen change. */
  tree: string
}

/** `customerChange` and `deleteCopiesFor` as in publish.ts. */
export const UpdateMetaSchema = z.strictObject({
  meta: PageMetaSchema,
  baseTree: Sha,
  customerChange: CustomerChangeSchema.optional(),
  customer: ShownCustomerSchema.optional(),
  deleteCopiesFor: DeleteCopiesForSchema.optional(),
})
export type UpdateMeta = z.input<typeof UpdateMetaSchema>

/**
 * For a page that changed hands in this commit (a transfer, or a correction of a name that a push had changed): `done`
 * when its access is private again, its password and share links are gone and its saved app data is deleted; `pending`
 * when the hub could not write that yet. The webhook or the cron then does it, which can take a while: until then
 * the old customer may still open the page, so the owner should set it to private now. Absent otherwise.
 */
export const ACCESS_RESETS = ['done', 'pending'] as const
export type AccessReset = (typeof ACCESS_RESETS)[number]

export const CommitResponseSchema = z.object({
  commit: z.string(),
  accessReset: z.enum(ACCESS_RESETS).optional(),
  /** Names that the request left out of `syncExclude` and the hub wrote into page.json all the same (keptExclusions). */
  keptExclusions: z.array(z.string()).optional(),
})
export type CommitResponse = z.infer<typeof CommitResponseSchema>

/** One commit that changed `pages/<slug>`. */
export interface PageVersion {
  commit: string
  /** First line of the commit message. */
  message: string
  /** ISO 8601 time the content was made: the original deploy time of imported versions. */
  createdAt: string
  source: CatalogVersionSource
  /** null when the hub has no deploy record of this commit. */
  deployStatus: CatalogDeployStatus | null
  /** The version the page shows now (the newest). */
  current: boolean
}

export interface VersionsResponse {
  /** Newest first. */
  versions: PageVersion[]
  /** Value of `?page=` for older versions, null at the end. */
  nextPage: number | null
}

/**
 * `customerChange` as in publish.ts, about the customer of the version that is restored. `syncExclude` never loses a name
 * by a restore, whether the page syncs or not: the version may be from before the owner kept something on the device.
 */
export const RestoreSchema = z.strictObject({
  commit: Sha,
  customerChange: CustomerChangeSchema.optional(),
  /** The names shown with the question: a restore has no `baseTree`, so this is how the hub sees a change meanwhile. */
  customer: ShownCustomerSchema.optional(),
  deleteCopiesFor: DeleteCopiesForSchema.optional(),
})
export type Restore = z.infer<typeof RestoreSchema>

/** GitHub's recursive tree listing, passed through unparsed by the Worker and checked by the client. */
export const GitTreeSchema = z.object({
  sha: Sha,
  truncated: z.boolean(),
  tree: z.array(z.object({ path: z.string(), type: z.string(), sha: Sha, size: z.number().optional() })),
})
export type GitTree = z.infer<typeof GitTreeSchema>

/** Files of `site/` in a page tree: path relative to `site/`, blob SHA and size. */
export function siteFilesOf(tree: GitTree): { path: string; sha: string; size: number }[] {
  return tree.tree
    .filter((entry) => entry.type === 'blob' && entry.path.startsWith('site/'))
    .map((entry) => ({ path: entry.path.slice('site/'.length), sha: entry.sha, size: entry.size ?? 0 }))
}
