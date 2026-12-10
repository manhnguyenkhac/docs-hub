import {
  and,
  createDb,
  type DeployStatus,
  desc,
  eq,
  type PageVisibility,
  pageAccess,
  pages,
  pageVersions,
  type SQL,
} from '@docs-hub/db'
import {
  type CatalogDeployStatus,
  type CatalogPage,
  CatalogQuerySchema,
  type CatalogResponse,
  type CatalogVisibility,
  type PageStatus,
  type PageType,
} from '@docs-hub/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'

// GET /api/pages (T2.6): the whole catalog in one D1 query; the SPA searches and sorts it on the device (D-23).
// Behind requireOwner like every /api route.

// The shared contract repeats two enums of @docs-hub/db so the SPA does not import the database package: keep equal.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Expect<T extends true> = T
export type CatalogEnumsMatchDb = [
  Expect<Same<CatalogVisibility, PageVisibility>>,
  Expect<Same<CatalogDeployStatus, DeployStatus>>,
]

export const pagesRoutes = new Hono<AppEnv>().get('/', async (c) => {
  const query = CatalogQuerySchema.safeParse(c.req.query())
  if (!query.success) return apiError(c, 400, 'bad_request', 'Invalid filter')
  const { project, type, status } = query.data

  const filters: SQL[] = []
  if (project !== undefined) filters.push(eq(pages.project, project))
  if (type !== undefined) filters.push(eq(pages.type, type))
  if (status !== undefined) filters.push(eq(pages.status, status))

  const db = createDb(c.env.DB)
  const rows = await db
    .select({
      slug: pages.slug,
      title: pages.title,
      type: pages.type,
      project: pages.project,
      customer: pages.customer,
      status: pages.status,
      summary: pages.summary,
      tags: pages.tags,
      appliesTo: pages.appliesTo,
      verifiedAt: pages.verifiedAt,
      searchText: pages.searchText,
      visibility: pageAccess.visibility,
      deployStatus: pageVersions.deployStatus,
      updatedAt: pages.updatedAt,
    })
    .from(pages)
    .leftJoin(pageAccess, eq(pageAccess.slug, pages.slug))
    .leftJoin(pageVersions, eq(pageVersions.id, pages.currentVersionId))
    .where(and(...filters))
    .orderBy(desc(pages.updatedAt), pages.slug)

  const body: CatalogResponse = {
    pages: rows.map(
      (row): CatalogPage => ({
        ...row,
        // Written only by the reconcile from page.json checked by PageMetaSchema.
        type: row.type as PageType,
        status: row.status as PageStatus,
        visibility: row.visibility ?? 'private',
        updatedAt: row.updatedAt.toISOString(),
      }),
    ),
  }
  return c.json(body)
})
