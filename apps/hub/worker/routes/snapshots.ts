import { createDb } from '@docs-hub/db'
import type { PageSnapshots } from '@docs-hub/shared'
import { type Context, Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'
import { listSnapshots, makeCurrent } from '../lib/page-snapshots.ts'

// The saved app data of a page and going back to an older copy (contract in @docs-hub/shared snapshots.ts). Owner
// session only: no path here is in TOKEN_ROUTES.

const pageNotFound = (c: Context) => apiError(c, 404, 'page_not_found', 'No such page in the catalog')

export const snapshotsRoutes = new Hono<AppEnv>()

snapshotsRoutes.get('/:slug/snapshots', async (c) => {
  const saved = await listSnapshots(createDb(c.env.DB), c.req.param('slug'))
  return saved ? c.json<PageSnapshots>(saved) : pageNotFound(c)
})

snapshotsRoutes.post('/:slug/snapshots/:id/use', async (c) => {
  // Anything that is not an id matches no row.
  const id = /^[1-9]\d{0,14}$/.test(c.req.param('id')) ? Number(c.req.param('id')) : 0
  const saved = await makeCurrent(createDb(c.env.DB), c.req.param('slug'), id, Date.now())
  if (!saved) return pageNotFound(c)
  // Using the current copy again is fine: the owner gets what they asked for.
  if (!saved.snapshots.some((snapshot) => snapshot.id === id)) {
    return apiError(c, 404, 'snapshot_not_found', 'No such saved copy of this page')
  }
  return c.json<PageSnapshots>(saved)
})
