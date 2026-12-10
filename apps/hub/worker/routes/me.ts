import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'

/** GET /api/me: the signed-in owner's display name and avatar (no email or ids). */
export const meRoutes = new Hono<AppEnv>().get('/', (c) => {
  const { name, image } = c.var.owner
  return c.json({ name, image })
})
