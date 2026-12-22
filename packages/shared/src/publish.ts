import { z } from 'zod'
import { PageMetaSchema } from './page-meta.ts'
import { PUBLISH_MAX_FILES, SITE_MAX_FILE_BYTES } from './site-check.ts'
import { isValidSlug } from './slug.ts'
import { SYNC_EXCLUDE_MAX_PATTERN_LENGTH, SYNC_EXCLUDE_MAX_PATTERNS } from './sync-exclude.ts'

// Contract of the publish API (T4.1, T4.2), for the owner's session or an API token of scope `pages:write`:
//   POST /api/publish/blobs    body { content: <base64>, encoding: 'base64' } streamed to GitHub → BlobResponse
//   POST /api/publish/commit   PublishCommit → CommitResponse
// Errors of the commit: 400 bad_request, 400 invalid_site, 409 slug_taken (create), 404 page_not_found (update),
// 409 page_changed (update, `baseTree` is stale), 409 head_moved (main kept moving), 409 commit_refused (GitHub does
// not let the hub move main: a rule of the repo; nothing was written), 422 unknown_blob, and 503 github_not_configured,
// 502 github_error, 429 github_busy (with Retry-After) as everywhere. `invalid_site` also carries `error.problems`
// (SiteProblem[]). 409 customer_change_required (the customer changes and `customerChange` is missing; nothing was
// written) carries `error.customer` (CustomerNames). 409 copies_deletion_required (the page excludes more from now on
// and `deleteCopiesFor` lacks a name; nothing was written) carries `error.exclusions`, those names. 409
// too_many_exclusions: with the names that stay (keptExclusions) the list does not fit into page.json. Errors of a blob:
// 411 length_required, 413 payload_too_large, 415 unsupported_media_type, and 502 github_error for anything GitHub or the
// connection refused: send it again.

/** Largest body of one blob request: a 25 MiB file in base64 plus the JSON around it. */
export const PUBLISH_MAX_BLOB_BODY_BYTES = Math.ceil(SITE_MAX_FILE_BYTES / 3) * 4 + 1024

const Sha = z.string().regex(/^[0-9a-f]{40}$/)

export interface BlobResponse {
  sha: string
}

/**
 * What another customer in page.json means, for every request that makes a version (publish, metadata, restore):
 * - `rename` corrects the name: the access level, the password, the share links and the saved app data stay.
 * - `transfer` gives the page to somebody else: it becomes private (a page that is taken down stays so), its password is
 *   removed, its share links are revoked and its saved app data is deleted from the hub; this cannot be undone.
 * Needed when the customer of the new version differs from the one the page has now, also when one is added or removed;
 * without it the hub writes nothing and answers 409 customer_change_required with `error.customer`. Ignored when the
 * customer stays and for a page that does not exist yet (a slug that is made again always starts afresh). A change that
 * arrives by `git push` cannot say it, so it counts as a transfer.
 */
export const CUSTOMER_CHANGES = ['rename', 'transfer'] as const
export const CustomerChangeSchema = z.enum(CUSTOMER_CHANGES)
export type CustomerChange = z.infer<typeof CustomerChangeSchema>

/** The customer a page has now and the one it would get; null when page.json names none. */
export const CustomerNamesSchema = z.object({ from: z.string().nullable(), to: z.string().nullable() })
export type CustomerNames = z.infer<typeof CustomerNamesSchema>

/**
 * `customer` of a request: the two names the owner answered `customerChange` for. Optional; when it is sent and the
 * hub finds other names (somebody changed the page meanwhile), it answers 409 customer_change_required again with the
 * names it found. The hub also asks again when a commit rebuilt on a newer `main` finds other names than the first try.
 */
const CUSTOMER_NAME = z.string().max(100).nullable()
export const ShownCustomerSchema = z.strictObject({ from: CUSTOMER_NAME, to: CUSTOMER_NAME })

/**
 * `deleteCopiesFor` of a request that makes a version: new names on the page's `syncExclude`, as excludedNames() writes
 * them, for which the owner agreed that the hub deletes every copy of the page's data that it keeps. Those copies still
 * hold what the names stand for. Needed when there are such copies; the ones in the backup repo stay in any case. A
 * `git push` cannot be asked: there the copies go.
 */
export const DeleteCopiesForSchema = z
  .array(z.string().max(SYNC_EXCLUDE_MAX_PATTERN_LENGTH + 20))
  .max(2 * SYNC_EXCLUDE_MAX_PATTERNS)

export const PublishCommitSchema = z.strictObject({
  slug: z.string().refine(isValidSlug),
  meta: PageMetaSchema,
  /** The whole new `site/`: a file of the current version that is not listed is deleted. */
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(500),
        sha: Sha,
        size: z.number().int().min(0).max(SITE_MAX_FILE_BYTES),
      }),
    )
    .min(1)
    .max(PUBLISH_MAX_FILES),
  /** null creates a new page; otherwise the tree SHA of the version being replaced (PageMetaResponse.tree). */
  baseTree: Sha.nullable(),
  /** Short note shown in the version list. */
  note: z.string().trim().max(200).optional(),
  customerChange: CustomerChangeSchema.optional(),
  customer: ShownCustomerSchema.optional(),
  deleteCopiesFor: DeleteCopiesForSchema.optional(),
  /**
   * The files were built by the page's own app repository from this commit of it (T6.5): the version is listed as
   * `app-build`, with the commit in its note. Only for a request with an API token; one with the owner's session is a
   * 400 bad_request. The hub cannot look into the app repo, so it takes the commit on trust.
   */
  appCommit: Sha.optional(),
})
export type PublishCommit = z.input<typeof PublishCommitSchema>
