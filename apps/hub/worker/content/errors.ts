import type { SiteProblem } from '@docs-hub/shared'
import type { ErrorHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../auth/middleware.ts'
import { GitHubApiError, GitHubAppConfigError, GitHubBusyError } from '../github/errors.ts'
import { apiError } from '../lib/api-error.ts'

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
  /** Only for `invalid_site`. */
  readonly problems: SiteProblem[] | undefined

  constructor(code: keyof typeof REFUSALS, problems?: SiteProblem[]) {
    super(code)
    this.name = 'ContentError'
    this.code = code
    this.problems = problems
  }
}

/** Answers for everything the content routes throw; anything else goes to the app's own handler (500). */
export const contentErrorHandler: ErrorHandler<AppEnv> = (error, c) => {
  if (error instanceof ContentError) {
    const [status, message] = REFUSALS[error.code]
    if (!error.problems) return apiError(c, status, error.code, message)
    return c.json({ error: { code: error.code, message, problems: error.problems } }, status)
  }
  if (error instanceof GitHubAppConfigError) {
    console.error(error.message)
    return apiError(c, 503, 'github_not_configured', 'GitHub App is not configured')
  }
  if (error instanceof GitHubApiError) {
    // The message names the endpoint and the status only.
    console.error(`${c.req.method} ${c.req.path} failed: ${error.message}`)
    if (!(error instanceof GitHubBusyError)) return apiError(c, 502, 'github_error', 'GitHub request failed')
    c.header('Retry-After', String(error.retryAfter))
    return apiError(c, 429, 'github_busy', 'GitHub is limiting requests')
  }
  throw error
}
