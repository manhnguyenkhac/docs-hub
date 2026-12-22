import type { CustomerNames, SiteProblem } from '@docs-hub/shared'
import type { ErrorHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../auth/middleware.ts'
import { GitHubApiError, GitHubAppConfigError, GitHubBusyError } from '../github/errors.ts'

const REFUSALS = {
  bad_request: [400, 'Invalid request'],
  invalid_site: [400, 'The files break the rules for site/'],
  page_not_found: [404, 'Page not found'],
  version_not_found: [404, 'The page has no such version'],
  blob_not_found: [404, 'File not found'],
  slug_taken: [409, 'The page already exists'],
  page_changed: [409, 'The page changed since it was read'],
  head_moved: [409, 'The content repo kept changing'],
  commit_refused: [409, 'GitHub does not let the hub update main of the content repo'],
  customer_change_required: [
    409,
    'The customer changed. Only the owner of the page can say whether the name was corrected (rename) or the page goes to another customer (transfer): ask them, never choose for them',
  ],
  copies_deletion_required: [
    409,
    'syncExclude has new names, so the hub deletes every copy of the page data that it keeps. Ask the owner, then send exactly these names as deleteCopiesFor',
  ],
  too_many_exclusions: [
    409,
    'syncExclude does not fit into page.json with the names that stay on it while the page syncs',
  ],
  already_current: [409, 'This version is already the current one'],
  invalid_version: [409, 'page.json of this version is missing or invalid'],
  invalid_meta: [409, 'page.json is missing or invalid'],
  length_required: [411, 'Content-Length is required'],
  payload_too_large: [413, 'Payload too large'],
  unsupported_media_type: [415, 'Content-Type must be application/json'],
  unknown_blob: [422, 'A file was not uploaded'],
} as const satisfies Record<string, readonly [ContentfulStatusCode, string]>

/** A content request the hub refuses; nothing was changed in the repo. */
export class ContentError extends Error {
  readonly code: keyof typeof REFUSALS
  /**
   * More fields of the error body: `problems` of invalid_site, `customer` of customer_change_required, `exclusions` of
   * copies_deletion_required (new names) and too_many_exclusions (names that stay).
   */
  readonly details: { problems?: SiteProblem[]; customer?: CustomerNames; exclusions?: string[] }

  constructor(code: keyof typeof REFUSALS, details: ContentError['details'] = {}) {
    super(code)
    this.name = 'ContentError'
    this.code = code
    this.details = details
  }
}

/** Failures of requests that reset the access of the page before they failed (D-67). */
const afterReset = new WeakSet<object>()

/** The answer to `error` says that the access of the page was reset all the same (`accessReset: 'done'`). */
export function markAccessReset(error: unknown) {
  if (typeof error === 'object' && error !== null) afterReset.add(error)
}

/**
 * Answers for everything the content routes throw; anything else goes to the app's own handler (500), unless the
 * access of the page was reset before: then the answer must say so.
 */
export const contentErrorHandler: ErrorHandler<AppEnv> = (error, c) => {
  const reset = afterReset.has(error) ? { accessReset: 'done' } : {}
  const answer = (status: ContentfulStatusCode, code: string, message: string) =>
    c.json({ error: { code, message, ...reset } }, status)
  if (error instanceof ContentError) {
    const [status, message] = REFUSALS[error.code]
    return c.json({ error: { code: error.code, message, ...error.details, ...reset } }, status)
  }
  if (error instanceof GitHubAppConfigError) {
    console.error(error.message)
    return answer(503, 'github_not_configured', 'GitHub App is not configured')
  }
  if (error instanceof GitHubApiError) {
    // The message names the endpoint and the status only.
    console.error(`${c.req.method} ${c.req.path} failed: ${error.message}`)
    if (!(error instanceof GitHubBusyError)) return answer(502, 'github_error', 'GitHub request failed')
    c.header('Retry-After', String(error.retryAfter))
    return answer(429, 'github_busy', 'GitHub is limiting requests')
  }
  if (!afterReset.has(error)) throw error
  // As the app's own handler: a failed D1 query error carries its parameters.
  console.error(`${c.req.method} ${c.req.path} failed: ${error.name}`)
  return answer(500, 'internal_error', 'Internal error')
}
