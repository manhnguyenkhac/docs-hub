import { createDb } from '@docs-hub/db'
import { type Auth, createAuth } from './auth.ts'
import { type AuthConfig, AuthConfigError, parseAuthEnv } from './config.ts'

export type { Auth } from './auth.ts'
export { AUTH_BASE_PATH, createAuth, LOGIN_PATH } from './auth.ts'
export { type AuthConfig, AuthConfigError, emailForGitHubId, parseAuthEnv } from './config.ts'

export type AuthState = { ok: true; auth: Auth; config: AuthConfig } | { ok: false; reason: string }

export type ResolveAuth = (env: Env) => AuthState

// One Better Auth instance per isolate (D-19, D-47), built on the first request from `c.env` and rebuilt only when the
// secrets or the D1 binding change. Missing secrets never throw: /api/health keeps working and protected routes
// answer 503, so a deploy made before the secrets exist (or CI without secrets) still starts.
let isolate: { key: string; db: unknown; state: AuthState } | undefined

export const getAuthState: ResolveAuth = (env) => {
  let config: AuthConfig
  try {
    config = parseAuthEnv(env)
  } catch (error) {
    if (error instanceof AuthConfigError) return { ok: false, reason: error.message }
    throw error
  }
  const key = JSON.stringify(config)
  if (isolate?.key !== key || isolate.db !== env.DB) {
    isolate = { key, db: env.DB, state: { ok: true, auth: createAuth({ db: createDb(env.DB), config }), config } }
  }
  return isolate.state
}
