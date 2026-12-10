import { Hono } from 'hono'
import type { ResolveAuth } from '../auth/index.ts'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'

// Only the Better Auth endpoints the GitHub sign-in needs reach its handler (D-47); every other one (sign-up, account
// linking, token access, user updates…) answers 404. Better Auth itself checks Origin and the OAuth state.
export function authRoutes(resolveAuth: ResolveAuth) {
  const routes = new Hono<AppEnv>()
  const forward = (c: { env: Env; req: { raw: Request } }) => {
    const state = resolveAuth(c.env)
    return state.ok ? state.auth.handler(c.req.raw) : null
  }
  for (const [method, path] of [
    ['POST', '/sign-in/social'],
    ['GET', '/callback/github'],
    ['POST', '/sign-out'],
  ] as const) {
    routes.on(
      method,
      path,
      async (c) => (await forward(c)) ?? apiError(c, 503, 'auth_not_configured', 'Sign-in is not configured'),
    )
  }
  routes.all('*', (c) => apiError(c, 404, 'not_found', 'Not found'))
  return routes
}
