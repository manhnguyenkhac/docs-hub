import { z } from 'zod'
import { PageMetaSchema } from './page-meta.ts'
import { PUBLISH_MAX_FILES, SITE_MAX_FILE_BYTES } from './site-check.ts'
import { isValidSlug } from './slug.ts'

// Contract of the publish API (T4.1, T4.2), for the owner's session or an API token of scope `pages:write`:
//   POST /api/publish/blobs    body { content: <base64>, encoding: 'base64' } streamed to GitHub → BlobResponse
//   POST /api/publish/commit   PublishCommit → CommitResponse
// Errors of the commit: 400 bad_request, 400 invalid_site, 409 slug_taken (create), 404 page_not_found (update),
// 409 page_changed (update, `baseTree` is stale), 409 head_moved (main kept moving), 409 commit_refused (GitHub does
// not let the hub move main: a rule of the repo; nothing was written), 422 unknown_blob, and 503 github_not_configured,
// 502 github_error, 429 github_busy (with Retry-After) as everywhere. `invalid_site` also carries `error.problems`
// (SiteProblem[]). Errors of a blob: 411 length_required, 413 payload_too_large, 415 unsupported_media_type, and
// 502 github_error for anything GitHub or the connection refused: send it again.

/** Largest body of one blob request: a 25 MiB file in base64 plus the JSON around it. */
export const PUBLISH_MAX_BLOB_BODY_BYTES = Math.ceil(SITE_MAX_FILE_BYTES / 3) * 4 + 1024

const Sha = z.string().regex(/^[0-9a-f]{40}$/)

export interface BlobResponse {
  sha: string
}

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
})
export type PublishCommit = z.input<typeof PublishCommitSchema>
