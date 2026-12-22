import { z } from 'zod'

// Owner sign-in settings (D-19, D-47). Secrets are read from env with zod rather than typed Env:
// worker-configuration.d.ts is generated without secrets in CI (D-37).

export class AuthConfigError extends Error {
  override name = 'AuthConfigError'
}

export interface AuthConfig {
  /** BETTER_AUTH_SECRET: signs cookies and encrypts OAuth state; at least 32 characters. */
  secret: string
  /** Origin of the hub (BETTER_AUTH_URL), e.g. `https://hub.example`; the GitHub callback is under it. */
  baseURL: string
  githubClientId: string
  githubClientSecret: string
  /** Numeric GitHub user id of the only account allowed to sign in. */
  ownerGitHubId: string
}

/** The origin of `value` when it is a bare https origin (http only for localhost); otherwise null. */
export function originOf(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
  return url.origin
}

const AuthEnvSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.string().refine((value) => originOf(value) !== null),
  GITHUB_APP_CLIENT_ID: z.string().min(1),
  GITHUB_APP_CLIENT_SECRET: z.string().min(1),
  OWNER_GITHUB_ID: z.string().regex(/^[1-9]\d{0,19}$/),
})

/**
 * Variables Better Auth reads by itself (nodejs_compat copies Worker vars and secrets into process.env) that would
 * bypass these settings: replace the signing secret, widen the accepted origins and callback URLs, or turn telemetry
 * on. Sign-in refuses to start while one is set.
 */
export const BYPASSING_ENV_NAMES = ['BETTER_AUTH_SECRETS', 'BETTER_AUTH_TRUSTED_ORIGINS', 'BETTER_AUTH_TELEMETRY']

/** Reads the sign-in secrets; the error names the bad variables, never their values. */
export function parseAuthEnv(env: unknown): AuthConfig {
  const parsed = AuthEnvSchema.safeParse(env)
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'env')))]
    throw new AuthConfigError(`Sign-in is not configured: ${names.join(', ')}`)
  }
  const bypassing = BYPASSING_ENV_NAMES.filter((name) => (env as Record<string, unknown>)[name] !== undefined)
  if (bypassing.length > 0) throw new AuthConfigError(`Sign-in refuses these variables: ${bypassing.join(', ')}`)
  return {
    secret: parsed.data.BETTER_AUTH_SECRET,
    baseURL: originOf(parsed.data.BETTER_AUTH_URL) as string,
    githubClientId: parsed.data.GITHUB_APP_CLIENT_ID,
    githubClientSecret: parsed.data.GITHUB_APP_CLIENT_SECRET,
    ownerGitHubId: parsed.data.OWNER_GITHUB_ID,
  }
}

/**
 * The `user.email` stored for a GitHub account. The hub never reads the real email (the GitHub App has no Email
 * permission, D-09), and Better Auth needs a unique email, so it is derived from the numeric id under the reserved
 * `.invalid` domain (RFC 2606), which can never be delivered to anyone.
 */
export function emailForGitHubId(githubId: string): string {
  return `github-${githubId}@docs-hub.invalid`
}
