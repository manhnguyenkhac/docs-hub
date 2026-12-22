import {
  type CatalogResponse,
  type CommitResponse,
  type CustomerChange,
  type CustomerNames,
  type GitTree,
  GitTreeSchema,
  type HubFetch,
  mayHaveCommitted,
  type PageMeta,
  type PageMetaResponse,
  siteFilesOf,
  type UpdateMeta,
} from '@docs-hub/shared'
import { type QueryClient, queryOptions } from '@tanstack/react-query'
import { ApiError, pagesQuery, request, sendJson } from './api'
import { accessQuery } from './api-access'
import { snapshotsQuery } from './api-snapshots'
import { versionsQuery } from './api-versions'
import { withMeta } from './meta-form'

// The typed client for publishing and page.json, next to lib/api.ts.

export function fetchPageMeta(slug: string): Promise<PageMetaResponse> {
  return request<PageMetaResponse>(`/api/pages/${slug}/meta`)
}

/**
 * page.json as it is in the content repo now, read once each time a form opens: the form keeps the version it started
 * from (`tree`), so a background refresh must not replace it.
 */
export const pageMetaQuery = (slug: string) =>
  queryOptions({
    queryKey: ['pages', slug, 'meta'],
    queryFn: () => fetchPageMeta(slug),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  })

/** The publish screen waits for the list of files: without an answer by then it asks the owner instead. */
const FILES_TIMEOUT_MS = 20_000

/** Files of `site/` at a commit, or null when GitHub cut the list short. A commit never changes. */
export const pageFilesQuery = (slug: string, commit: string) =>
  queryOptions({
    queryKey: ['pages', slug, 'files', commit],
    queryFn: async () => {
      const signal = AbortSignal.timeout(FILES_TIMEOUT_MS)
      const tree: GitTree = GitTreeSchema.parse(
        await request(`/api/pages/${slug}/versions/${commit}/files`, { signal }),
      )
      return tree.truncated ? null : siteFilesOf(tree)
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })

/** Commits page.json; fails with `commit_unknown` when the change may have been saved all the same. */
export async function updatePageMeta(
  slug: string,
  meta: PageMeta,
  baseTree: string,
  customerChange: CustomerChange | null = null,
  customer: CustomerNames | null = null,
  deleteCopiesFor: string[] | null = null,
): Promise<CommitResponse> {
  try {
    const answer = customerChange && { customerChange, ...(customer && { customer }) }
    const body = { meta, baseTree, ...answer, ...(deleteCopiesFor && { deleteCopiesFor }) } satisfies UpdateMeta
    return await sendJson<CommitResponse>('PUT', `/api/pages/${slug}/meta`, body)
  } catch (error) {
    if (!mayHaveCommitted(error)) throw error
    // What the hub did to the access before it failed stays known.
    throw new ApiError(0, 'commit_unknown', [], null, error instanceof ApiError ? error.accessReset : null)
  }
}

/** `fetch` for publishPage with the owner's cookie; aborting also ends a request on its way. */
export function hubFetch(signal: AbortSignal): HubFetch {
  return (path, init) => fetch(path, { ...init, credentials: 'same-origin', signal })
}

/**
 * After a commit: shows the new page.json at once, then loads the catalog, the access rule, the versions and the saved
 * app data again. The hub wrote them before it answered, so this brings the new state (a new page, the access reset of
 * another customer, the new version and its deploy, sync turned on or off). A request that was already on its way is
 * dropped: it may hold the state before the commit.
 */
export function showMetaInCatalog(
  queryClient: QueryClient,
  slug: string,
  meta: PageMeta,
  customerChange: CustomerChange | null = null,
): void {
  queryClient.setQueryData(pagesQuery.queryKey, (catalog: CatalogResponse | undefined) =>
    catalog
      ? {
          ...catalog,
          pages: catalog.pages.map((page) => (page.slug === slug ? withMeta(page, meta, customerChange) : page)),
        }
      : undefined,
  )
  void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
  void queryClient.invalidateQueries({ queryKey: accessQuery(slug).queryKey })
  void queryClient.invalidateQueries({ queryKey: versionsQuery(slug).queryKey })
  void queryClient.invalidateQueries({ queryKey: snapshotsQuery(slug).queryKey })
}
