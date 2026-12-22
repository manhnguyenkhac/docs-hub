// Error messages never contain the app JWT, an installation token or PEM text.

/** The GitHub App secrets are missing or unusable. */
export class GitHubAppConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitHubAppConfigError'
  }
}

/** GitHub answered an app-level call (token minting) with an unexpected status or body. */
export class GitHubApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
  }
}

/** GitHub refused the call because of its primary or a secondary rate limit; nothing was done. */
export class GitHubBusyError extends GitHubApiError {
  /** Seconds to wait before trying again. */
  readonly retryAfter: number

  constructor(status: number, message: string, retryAfter: number) {
    super(status, message)
    this.name = 'GitHubBusyError'
    this.retryAfter = retryAfter
  }
}

/** GitHub: without a header that says how long, wait at least a minute. */
const DEFAULT_RETRY_AFTER_S = 60
const MAX_RETRY_AFTER_S = 3600

/**
 * The error for a GitHub answer with an unexpected status. `endpoint` is the documented path template, so no data gets
 * into the message; the body is dropped unread.
 */
export async function gitHubError(res: Response, endpoint: string, now = Date.now()): Promise<GitHubApiError> {
  await res.body?.cancel()
  const message = `GitHub ${endpoint} returned ${res.status}`
  const exhausted = res.headers.get('x-ratelimit-remaining') === '0'
  const limited = res.status === 429 || (res.status === 403 && (exhausted || res.headers.has('retry-after')))
  if (!limited) return new GitHubApiError(res.status, message)
  // x-ratelimit-reset is in epoch seconds. A missing or odd header counts as 0 and falls through to the default.
  const reset = exhausted ? Number(res.headers.get('x-ratelimit-reset')) - now / 1000 : 0
  const wait = [Number(res.headers.get('retry-after')), reset].find((s) => s > 0) ?? DEFAULT_RETRY_AFTER_S
  return new GitHubBusyError(res.status, message, Math.min(Math.ceil(wait), MAX_RETRY_AFTER_S))
}
