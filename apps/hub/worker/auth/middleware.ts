import type { MiddlewareHandler } from 'hono'
import { GITHUB_WEBHOOK_PATH } from '../github/webhook.ts'
import { apiError } from '../lib/api-error.ts'
import { AUTH_BASE_PATH } from './auth.ts'
import { emailForGitHubId } from './config.ts'
import type { ResolveAuth } from './index.ts'

export interface Owner {
  userId: string
  name: string
  image: string | null
}

export type AppEnv = { Bindings: Env; Variables: { owner: Owner } }

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The only /api requests that answer without the owner's session; each has its own protection. */
export function isPublicApiPath(method: string, path: string): boolean {
  if (path === '/api/health') return method === 'GET' || method === 'HEAD'
  // GitHub signs every delivery (HMAC, routes/github-webhook.ts); it never has a session or an Origin.
  if (path === GITHUB_WEBHOOK_PATH) return method === 'POST'
  return path === AUTH_BASE_PATH || path.startsWith(`${AUTH_BASE_PATH}/`)
}

/**
 * Protects every /api route by default (D-47): the request needs the owner's session (read from D1 on every request,
 * no cookie cache) and, for state-changing methods, an `Origin` equal to the hub origin. A session refreshed by Better
 * Auth (once a day while in use) gets its new cookie forwarded on the response.
 */
export function requireOwner(resolveAuth: ResolveAuth): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (isPublicApiPath(c.req.method, c.req.path)) return next()
    const state = resolveAuth(c.env)
    if (!state.ok) return apiError(c, 503, 'auth_not_configured', 'Sign-in is not configured')
    if (!SAFE_METHODS.has(c.req.method) && c.req.header('origin') !== state.config.baseURL) {
      return apiError(c, 403, 'forbidden_origin', 'Cross-origin request refused')
    }
    const { headers, response } = await state.auth.api.getSession({ headers: c.req.raw.headers, returnHeaders: true })
    for (const cookie of headers.getSetCookie()) c.header('Set-Cookie', cookie, { append: true })
    // The email is derived from the GitHub id (D-47): a session of anyone else, or one left over after
    // OWNER_GITHUB_ID changed, is refused.
    if (!response || response.user.email !== emailForGitHubId(state.config.ownerGitHubId)) {
      return apiError(c, 401, 'unauthorized', 'Sign-in required')
    }
    c.set('owner', { userId: response.user.id, name: response.user.name, image: response.user.image ?? null })
    await next()
  }
}
