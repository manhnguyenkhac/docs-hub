import { createDb } from '@docs-hub/db'
import type { BackupResponse } from '@docs-hub/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { readAccessBackup } from '../backup/access.ts'
import { listBackupPages, readChunk } from '../backup/snapshots.ts'
import { apiError } from '../lib/api-error.ts'

// What the owner can download as a backup (contract in @docs-hub/shared backup.ts). Read only; API tokens of scope
// `backup:read` reach both routes (TOKEN_ROUTES).
export const backupRoutes = new Hono<AppEnv>()

backupRoutes.get('/', async (c) => {
  const db = createDb(c.env.DB)
  const [pages, access] = await Promise.all([listBackupPages(db), readAccessBackup(db)])
  return c.json<BackupResponse>({ pages, access })
})

/** A non-negative integer small enough for a rowid; anything else matches no row. */
const intParam = (value: string) => (/^\d{1,15}$/.test(value) ? Number(value) : -1)

backupRoutes.get('/snapshots/:id/chunks/:idx', async (c) => {
  const text = await readChunk(createDb(c.env.DB), intParam(c.req.param('id')), intParam(c.req.param('idx')))
  if (text === null) return apiError(c, 404, 'snapshot_not_found', 'No such snapshot chunk')
  // Data written by a page on the hub's own origin: a browser may only save it, as with GET /api/blobs/:sha.
  return new Response(text, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
})
