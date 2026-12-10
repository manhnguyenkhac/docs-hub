import { Hono } from 'hono'
import { getAuthState, type ResolveAuth } from './auth/index.ts'
import { type AppEnv, requireOwner } from './auth/middleware.ts'
import { GITHUB_WEBHOOK_PATH } from './github/webhook.ts'
import { apiError } from './lib/api-error.ts'
import { authRoutes } from './routes/auth.ts'
import { defaultWebhookDeps, githubWebhookRoutes, type WebhookDeps } from './routes/github-webhook.ts'
import { meRoutes } from './routes/me.ts'
import { pagesRoutes } from './routes/pages.ts'

/**
 * The hub API. Tests pass their own `resolveAuth` (e.g. an unconfigured state) and webhook dependencies (a fake content
 * repo); the Worker uses the isolate's.
 */
export function createApp(resolveAuth: ResolveAuth = getAuthState, webhookDeps: WebhookDeps = defaultWebhookDeps) {
  const app = new Hono<AppEnv>()
  // API answers are per owner and per moment: never cached (a later service worker included) nor sniffed.
  app.use('/api/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
  })
  // Every /api route needs the owner's session unless isPublicApiPath lists it.
  app.use('/api/*', requireOwner(resolveAuth))
  app.get('/api/health', (c) => c.json({ ok: true }))
  app.route('/api/auth', authRoutes(resolveAuth))
  app.route('/api/me', meRoutes)
  app.route('/api/pages', pagesRoutes)
  app.route(GITHUB_WEBHOOK_PATH, githubWebhookRoutes(webhookDeps))
  app.all('/api/*', (c) => apiError(c, 404, 'not_found', 'Not found'))
  // Only the error's name is logged: a failed D1 query error carries its parameters (session token, IP address).
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path} failed: ${error.name}`)
    return apiError(c, 500, 'internal_error', 'Internal error')
  })
  return app
}

export default createApp()
