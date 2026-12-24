import { createDb, type Db } from '@docs-hub/db'
import { IMPORT_DEVICE_ID, type PageSnapshots, type SnapshotImportRules } from '@docs-hub/shared'
import { type Context, Hono } from 'hono'
import { readMeta, receiveChunk } from '../../../gate/src/server/sync-upload.ts'
import { SYNC_META_HEADER, type SyncUploadMeta } from '../../../gate/src/sync-protocol.ts'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'
import { type ImportPage, listSnapshots, makeCurrent, readImportPage } from '../lib/page-snapshots.ts'

// The saved app data of a page, going back to an older copy and bringing one back from a backup (contract in
// @docs-hub/shared snapshots.ts). Owner session only: no path here is in TOKEN_ROUTES.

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

// --- A copy from a backup ---

/** The page when a copy can be stored for it, else the refusal: devices could not get one that the gate keeps back. */
async function importablePage(
  c: Context<AppEnv>,
  db: Db,
  slug: string,
): Promise<(ImportPage & { excluded: string[] }) | Response> {
  const page = await readImportPage(db, slug)
  if (!page) return pageNotFound(c)
  const { gone, sync, excluded } = page
  if (gone) return apiError(c, 409, 'page_gone', 'The page was taken down; put it back first')
  if (!sync) return apiError(c, 409, 'sync_off', 'Data sync is off for this page')
  if (!excluded) return apiError(c, 409, 'exclusions_unknown', 'No note of what the page never uploads')
  return { ...page, excluded }
}

snapshotsRoutes.get('/:slug/snapshots/import', async (c) => {
  const page = await importablePage(c, createDb(c.env.DB), c.req.param('slug'))
  if (page instanceof Response) return page
  const { excluded, reset, customer } = page
  return c.json<SnapshotImportRules>({ excluded, reset, customer })
})

/**
 * What the hub decides itself: a complete copy becomes the current one, as if it had been edited at that moment
 * (receiveChunk stores no later time than that), and is kept like a change the owner made.
 */
const IMPORTED: Partial<SyncUploadMeta> = {
  deviceId: IMPORT_DEVICE_ID,
  createdAt: 8.64e15,
  edited: true,
  reason: 'archive',
}

snapshotsRoutes.post('/:slug/snapshots/import', async (c) => {
  const slug = c.req.param('slug')
  const db = createDb(c.env.DB)
  const meta = readMeta(c.req.header(SYNC_META_HEADER) ?? null, IMPORTED)
  // Not with the chunks in between, for the CPU's sake: receiveChunk checks with each that the page syncs, with the same
  // exclusions, and has not been reset. That it was taken down is seen at the last one, before the copy counts.
  if (!meta || meta.idx === 0 || meta.idx === meta.count - 1) {
    const page = await importablePage(c, db, slug)
    if (page instanceof Response) return page
  }
  if (!meta) return apiError(c, 400, 'bad_meta', 'Invalid chunk metadata')
  const result = await receiveChunk({ request: c.req.raw, db: c.env.DB, slug, now: Date.now() }, meta)
  if (!result.ok) {
    // Changed since the first chunk: say what.
    const page = meta.idx > 0 ? await importablePage(c, db, slug) : null
    if (page instanceof Response) return page
    if (result.retryAfter !== undefined) c.header('Retry-After', String(result.retryAfter))
    return apiError(c, result.status, result.error, 'The chunk was not stored')
  }
  // The browser asks for the list by itself: reading it here too would not fit in this request's 10 ms of CPU.
  return c.json({ received: meta.idx }, result.status === 202 ? 202 : 200)
})
