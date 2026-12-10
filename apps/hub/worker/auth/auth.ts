import { account, type Db, session, user, verification } from '@docs-hub/db'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { betterAuth } from 'better-auth/minimal'
import type { GithubProfile } from 'better-auth/social-providers'
import type { AuthConfig } from './config.ts'
import { fetchGitHubUser } from './github-user.ts'
import { ownerOnly } from './owner.ts'

// Better Auth for the hub (D-19, D-47): GitHub sign-in with the GitHub App's OAuth credentials, owner only, sessions
// in D1. The SPA starts the flow with POST /api/auth/sign-in/social and lands on /login?error=<code> when it fails.

export const AUTH_BASE_PATH = '/api/auth'
export const LOGIN_PATH = '/login'
export const SESSION_EXPIRES_IN_S = 7 * 24 * 60 * 60
export const SESSION_UPDATE_AGE_S = 24 * 60 * 60

// The hub commits with the App's installation token (D-44) and never acts as the owner, so the owner's user token
// (Contents read/write on the content repos) is not kept: these columns are blanked before every account write.
// encryptOAuthTokens stays on as a second line in case a future code path skips the hooks (D-41).
const NO_TOKENS = { accessToken: null, refreshToken: null, idToken: null }

/**
 * Better Auth's log sink: the message only. Its default logger also prints the error objects passed with a message,
 * and a failed D1 query error carries the query parameters (session token, IP address, user agent) into Workers Logs.
 */
export function logWithoutDetails(level: 'info' | 'warn' | 'error' | 'debug', message: string): void {
  if (level === 'error') console.error(`[better-auth] ${message}`)
  else console.warn(`[better-auth] ${message}`)
}

export interface CreateAuthOptions {
  db: Db
  config: AuthConfig
  /** Better Auth's per-isolate memory rate limit (sign-in: 3 per 10 s per IP). Tests turn it off. */
  rateLimit?: boolean
}

export function createAuth({ db, config, rateLimit = true }: CreateAuthOptions) {
  return betterAuth({
    baseURL: config.baseURL,
    basePath: AUTH_BASE_PATH,
    secret: config.secret,
    telemetry: { enabled: false },
    logger: { log: logWithoutDetails },
    database: drizzleAdapter(db, { provider: 'sqlite', schema: { user, session, account, verification } }),
    socialProviders: {
      github: {
        clientId: config.githubClientId,
        clientSecret: config.githubClientSecret,
        // GitHub Apps ignore OAuth scopes; the token gets the App's user permissions (D-09).
        disableDefaultScope: true,
        // Only the redirect flow with state and PKCE; never a token posted by the browser.
        disableIdTokenSignIn: true,
        getUserInfo: async (tokens) => {
          const info = await fetchGitHubUser(tokens.accessToken)
          // Better Auth types GithubProfile.id as a string while GitHub sends a number; Better Auth only reads `id`
          // (the account id, stored as text) and the owner check accepts both.
          return info && { user: info.user, data: info.data as unknown as GithubProfile }
        },
      },
    },
    user: { validateUserInfo: ownerOnly(config.ownerGitHubId) },
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: false },
      storeAccountCookie: false,
      // Tokens are not kept, so a returning sign-in has nothing to write to `account` (one D1 statement less).
      updateAccountOnSignIn: false,
      // OAuth state and PKCE verifier live in an encrypted 10-minute cookie bound to the browser instead of a
      // `verification` row: the callback saves three D1 statements, and an anonymous sign-in start writes nothing.
      storeStateStrategy: 'cookie',
    },
    databaseHooks: {
      account: {
        create: { before: async (data) => ({ data: { ...data, ...NO_TOKENS } }) },
        update: { before: async (data) => ({ data: { ...data, ...NO_TOKENS } }) },
      },
    },
    // No cookie cache: every request reads the session row, so sign-out and revocation apply at once.
    session: { expiresIn: SESSION_EXPIRES_IN_S, updateAge: SESSION_UPDATE_AGE_S, cookieCache: { enabled: false } },
    rateLimit: { enabled: rateLimit, storage: 'memory' },
    onAPIError: { errorURL: `${config.baseURL}${LOGIN_PATH}` },
    advanced: {
      // Better Auth skips these checks when it detects a test run; keep them on so tests see production behaviour.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>
