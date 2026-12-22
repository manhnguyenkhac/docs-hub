import { z } from 'zod'
import { PAGE_STATUSES, PAGE_TYPES, type PageStatus, type PageType } from './page-meta.ts'

// Contract of GET /api/pages (T2.6), shared by the hub Worker and the SPA.

/**
 * Filters of GET /api/pages for API clients; each one is an exact match and they combine with AND. Unknown parameters
 * are ignored. There is no customer filter: customer names must not end up in request URLs (Workers Logs). The SPA
 * loads the whole catalog once and filters on the device (D-23).
 */
export const CatalogQuerySchema = z.object({
  project: z.string().trim().min(1).max(100).optional(),
  type: z.enum(PAGE_TYPES).optional(),
  status: z.enum(PAGE_STATUSES).optional(),
})
export type CatalogQuery = z.infer<typeof CatalogQuerySchema>

/**
 * Access level and deploy state as the catalog shows them. They mirror PAGE_VISIBILITIES and DEPLOY_STATUSES of
 * `@docs-hub/db` (which the SPA must not import); the Worker route checks at compile time that they stay equal.
 */
export type CatalogVisibility = 'private' | 'password' | 'link' | 'public' | 'gone'
export type CatalogDeployStatus = 'pending' | 'live' | 'failed'

/** One catalog entry: page.json fields plus what D1 knows about the page. */
export interface CatalogPage {
  slug: string
  title: string
  type: PageType
  project: string
  customer: string | null
  status: PageStatus
  summary: string | null
  tags: string[]
  appliesTo: string | null
  /** Calendar date `YYYY-MM-DD` from page.json. */
  verifiedAt: string | null
  /** Accent-folded text the client searches (viFold, D-23). */
  searchText: string
  /** Access level; a page without a page_access row is private. */
  visibility: CatalogVisibility
  /** Deploy state of the version the entry was built from; null before the first version. */
  deployStatus: CatalogDeployStatus | null
  /** ISO 8601 time of the last catalog change. */
  updatedAt: string
}

export interface CatalogResponse {
  /** Most recently updated first. */
  pages: CatalogPage[]
}

/** A page whose `verifiedAt` is older than this is flagged as possibly out of date (PRD F1). */
export const STALE_AFTER_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

/** True when the page was last verified more than STALE_AFTER_DAYS ago; a page with no date is not flagged. */
export function isStale(verifiedAt: string | null, now: number): boolean {
  if (verifiedAt === null) return false
  const verified = Date.parse(`${verifiedAt}T00:00:00Z`)
  return Number.isFinite(verified) && Math.floor((now - verified) / DAY_MS) > STALE_AFTER_DAYS
}

// The router decodes search values as JSON, so `?q=42` arrives as a number: numbers are read as text.
const urlText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'number' ? String(value) : value),
    z.string().trim().min(1).max(max).optional().catch(undefined),
  )

/**
 * Search and filters of the catalog screen, kept in its URL (`/?q=…&type=…`). Each value that is blank, too long or
 * unknown is dropped on its own (`.catch`), so an old bookmark still opens the list instead of failing.
 */
export const CatalogSearchSchema = z.object({
  q: urlText(200),
  project: urlText(100),
  type: z.enum(PAGE_TYPES).optional().catch(undefined),
  status: z.enum(PAGE_STATUSES).optional().catch(undefined),
})
export type CatalogSearch = z.infer<typeof CatalogSearchSchema>

/**
 * The catalog URL search. A dropped value comes back as an explicit `undefined`: the router merges a route's search
 * over the raw URL search of its parents, so leaving the key out would bring the invalid raw value back.
 */
export function parseCatalogSearch(search: Record<string, unknown>): CatalogSearch {
  const { q, project, type, status } = CatalogSearchSchema.parse(search)
  return { q, project, type, status }
}
