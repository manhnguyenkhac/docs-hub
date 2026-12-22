import { Hono } from 'hono'
import { getAuthState, type ResolveAuth } from './auth/index.ts'
import { type AppEnv, requireOwner } from './auth/middleware.ts'
import { type ContentDeps, defaultContentDeps } from './content/deps.ts'
import { runCron } from './cron/index.ts'
import { GITHUB_WEBHOOK_PATH } from './github/webhook.ts'
import { apiError } from './lib/api-error.ts'
import { accessRoutes } from './routes/access.ts'
import { accessLogRoutes } from './routes/access-log.ts'
import { authRoutes } from './routes/auth.ts'
import { backupRoutes } from './routes/backup.ts'
import { blobRoutes, contentRoutes } from './routes/content.ts'
import { deploysRoutes } from './routes/deploys.ts'
import { devicesRoutes } from './routes/devices.ts'
import { defaultWebhookDeps, githubWebhookRoutes, type WebhookDeps } from './routes/github-webhook.ts'
import { goRoutes } from './routes/go.ts'
import { meRoutes } from './routes/me.ts'
import { pagesRoutes } from './routes/pages.ts'
import { publishRoutes } from './routes/publish.ts'
import { snapshotsRoutes } from './routes/snapshots.ts'
import { tokensRoutes } from './routes/tokens.ts'

/**
 * The hub API. Tests pass their own `resolveAuth` (e.g. an unconfigured state) and the webhook's and content routes'
 * dependencies (a fake content repo); the Worker uses the isolate's.
 */
export function createApp(
  resolveAuth: ResolveAuth = getAuthState,
  webhookDeps: WebhookDeps = defaultWebhookDeps,
  contentDeps: ContentDeps = defaultContentDeps,
) {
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
  app.route('/api/pages', accessRoutes)
  app.route('/api/pages', snapshotsRoutes)
  app.route('/api/pages', contentRoutes(contentDeps))
  app.route('/api/blobs', blobRoutes(contentDeps))
  app.route('/api/publish', publishRoutes(contentDeps))
  app.route('/api/deploys', deploysRoutes)
  app.route('/api/tokens', tokensRoutes)
  app.route('/api/backup', backupRoutes)
  app.route('/api/devices', devicesRoutes)
  app.route('/api/access-log', accessLogRoutes)
  app.route(GITHUB_WEBHOOK_PATH, githubWebhookRoutes(webhookDeps))
  // Outside /api, so outside requireOwner: it checks the owner's session itself (D-47).
  app.route('/go', goRoutes(resolveAuth))
  app.all('/api/*', (c) => apiError(c, 404, 'not_found', 'Not found'))
  // Only the error's name is logged: a failed D1 query error carries its parameters (session token, IP address).
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path} failed: ${error.name}`)
    return apiError(c, 500, 'internal_error', 'Internal error')
  })
  return app
}

const app = createApp()

export default {
  fetch: app.fetch,
  scheduled: (controller, env) => runCron(controller, env),
} satisfies ExportedHandler<Env>
