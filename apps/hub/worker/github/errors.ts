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
