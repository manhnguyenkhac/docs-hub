import { createDb } from '@docs-hub/db'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'

export const devicesRoutes = new Hono<AppEnv>()

/**
 * POST /api/devices/sign-out: for a lost phone (D-55). Ends every hub session but this one and every access cookie of
 * every page. Page cookies live on other origins for up to 30 days and only follow `cred_version`, so signing out of
 * the hub never reaches them. API tokens are revoked one by one (routes/tokens.ts).
 */
devicesRoutes.post('/sign-out', async (c) => {
  const d1 = createDb(c.env.DB).$client
  const at = Date.now()
  await d1.batch([
    d1.prepare('DELETE FROM session WHERE id <> ?1').bind(c.var.owner.sessionId),
    // A page without a row is private with cred_version 1: it needs one to count up from.
    d1.prepare('INSERT INTO page_access (slug) SELECT slug FROM pages WHERE true ON CONFLICT (slug) DO NOTHING'),
    // At least the current time in seconds: after a D1 Time Travel restore the counter is back at an old value, and
    // counting up by one could land on a number that an old cookie carries.
    d1
      .prepare('UPDATE page_access SET cred_version = max(cred_version + 1, ?1), updated_at = ?2')
      .bind(Math.floor(at / 1000), at),
  ])
  return c.json({ ok: true })
})
