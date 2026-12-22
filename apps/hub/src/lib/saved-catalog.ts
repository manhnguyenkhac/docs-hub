import { type CatalogResponse, PAGE_STATUSES, PAGE_TYPES } from '@docs-hub/shared'
import { z } from 'zod'

// The catalog the owner can still read without a network (T2.8). Only the body of a 200 answer of exactly
// GET /api/pages is kept, in a response built here: no header of the answer (a renewed session cookie, for instance)
// can end up on disk. It is deleted on sign-out and on any 401 (lib/api.ts), never kept for a signed-out device.

/** The catalog; `savedAt` (epoch ms) is set when it is the saved copy and not an answer of the server. */
export interface Catalog extends CatalogResponse {
  savedAt?: number
}

const CACHE = 'docs-hub-catalog'
const KEY = '/api/pages'
const SAVED_AT_HEADER = 'X-Saved-At'

/** A copy written by another version of the hub can have another shape: it then counts as no copy. */
const SavedCatalogSchema: z.ZodType<CatalogResponse> = z.object({
  pages: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      type: z.enum(PAGE_TYPES),
      project: z.string(),
      customer: z.string().nullable(),
      status: z.enum(PAGE_STATUSES),
      summary: z.string().nullable(),
      tags: z.array(z.string()),
      appliesTo: z.string().nullable(),
      verifiedAt: z.string().nullable(),
      searchText: z.string(),
      visibility: z.enum(['private', 'password', 'link', 'public', 'gone']),
      deployStatus: z.enum(['pending', 'live', 'failed']).nullable(),
      updatedAt: z.string(),
    }),
  ),
})

/** Counts the deletions, so an answer that was already on its way at sign-out is not saved after it. */
let deletions = 0

async function save(catalog: CatalogResponse, deletionsBefore: number): Promise<void> {
  const cache = await caches.open(CACHE)
  if (deletions !== deletionsBefore) return
  const headers = { 'Content-Type': 'application/json', [SAVED_AT_HEADER]: String(Date.now()) }
  await cache.put(KEY, new Response(JSON.stringify(catalog), { headers }))
}

async function readSaved(): Promise<Catalog | null> {
  const response = await caches.match(KEY, { cacheName: CACHE })
  if (!response) return null
  const catalog = SavedCatalogSchema.parse(await response.json())
  return { ...catalog, savedAt: Number(response.headers.get(SAVED_AT_HEADER)) }
}

/** Cache storage is missing on plain http and can be full or blocked: the hub then works without a saved copy. */
const bestEffort = <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null)

/**
 * The catalog from the network, saved for later; the saved copy when the network fails. An answer of the server is
 * never replaced by the copy, whatever its status.
 */
export async function withSavedCopy(load: () => Promise<CatalogResponse>): Promise<Catalog> {
  const deletionsBefore = deletions
  try {
    const catalog = await load()
    void bestEffort(save(catalog, deletionsBefore))
    return catalog
  } catch (error) {
    // fetch() rejects with a TypeError when there was no answer.
    const saved = error instanceof TypeError ? await bestEffort(readSaved()) : null
    if (!saved) throw error
    return saved
  }
}

export async function forgetSavedCatalog(): Promise<void> {
  deletions += 1
  if ('caches' in globalThis) await bestEffort(caches.delete(CACHE))
}
