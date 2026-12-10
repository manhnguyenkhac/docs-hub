import { z } from 'zod'
import type { KvCache } from '../lib/kv-cache.ts'
import { createGitHubApp, type GitHubApp, type GitHubAppState } from './app.ts'
import { GitHubAppConfigError } from './errors.ts'

export type {
  CachedInstallationToken,
  FetchLike,
  GitHubApp,
  GitHubAppOptions,
  GitHubAppState,
} from './app.ts'
export {
  createGitHubApp,
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  installationTokenCacheKey,
  TOKEN_REFRESH_MARGIN_MS,
} from './app.ts'
export { GitHubApiError, GitHubAppConfigError } from './errors.ts'

// Secrets are read from env with zod rather than typed Env: worker-configuration.d.ts is
// generated without secrets in CI (D-37).
const GitHubAppEnvSchema = z.object({
  GITHUB_APP_ID: z.string().regex(/^\d+$/),
  GITHUB_APP_INSTALLATION_ID: z.string().regex(/^\d+$/),
  GITHUB_APP_PRIVATE_KEY: z.string().min(1),
})

export interface GitHubAppConfig {
  appId: string
  installationId: string
  privateKeyPem: string
}

/** Reads the GitHub App secrets; the error names the bad variables, never their values. */
export function parseGitHubAppEnv(env: unknown): GitHubAppConfig {
  const parsed = GitHubAppEnvSchema.safeParse(env)
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'env')))]
    throw new GitHubAppConfigError(`GitHub App is not configured: ${names.join(', ')}`)
  }
  return {
    appId: parsed.data.GITHUB_APP_ID,
    installationId: parsed.data.GITHUB_APP_INSTALLATION_ID,
    privateKeyPem: parsed.data.GITHUB_APP_PRIVATE_KEY,
  }
}

// Per-isolate state (imported keys, memory token), replaced when the secrets change.
let isolate: { config: GitHubAppConfig; state: GitHubAppState } | undefined

/**
 * The GitHub App client for one request. Route handlers call `getGitHubApp(c.env, cache)`
 * with a KvCache for this request (the D1 `kv_cache` adapter once that table exists); the
 * cache stays per call while the imported keys and the memory token survive across requests
 * in the isolate.
 */
export function getGitHubApp(env: unknown, cache: KvCache): GitHubApp {
  const config = parseGitHubAppEnv(env)
  if (
    isolate?.config.appId !== config.appId ||
    isolate.config.installationId !== config.installationId ||
    isolate.config.privateKeyPem !== config.privateKeyPem
  ) {
    isolate = { config, state: {} }
  }
  return createGitHubApp({ ...config, cache, state: isolate.state })
}
