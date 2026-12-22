import {
  type CommitResponse,
  type CustomerChange,
  type CustomerNames,
  type GitTree,
  GitTreeSchema,
  type Restore,
  type VersionsResponse,
} from '@docs-hub/shared'
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { ApiError, request, sendJson } from './api'
import { type CompareResult, compareFiles } from './versions/compare'
import type { SourceKind } from './versions/source-lines'

// The version history part of the hub API (contract in @docs-hub/shared versions.ts).

const pageUrl = (slug: string) => `/api/pages/${encodeURIComponent(slug)}`
/** As in pagesQuery: a 4xx will not change on retry, anything else gets one more try. */
const retry = (failures: number, error: Error) => failures < 1 && !(error instanceof ApiError && error.status < 500)

/** The versions of a page, newest first, one API page at a time. useFollowedVersions keeps it fresh during a deploy. */
export const versionsQuery = (slug: string) =>
  infiniteQueryOptions({
    queryKey: ['versions', slug, 'list'],
    queryFn: ({ pageParam, signal }) =>
      request<VersionsResponse>(`${pageUrl(slug)}/versions?page=${pageParam}`, { signal }),
    initialPageParam: 1,
    getNextPageParam: (last) => last.nextPage,
    staleTime: 10_000,
    retry,
  })

/** What is in a commit never changes. */
const IMMUTABLE = { staleTime: Number.POSITIVE_INFINITY, retry } as const

/** The files of a page at one commit. */
export const versionFilesQuery = (slug: string, commit: string) =>
  queryOptions({
    ...IMMUTABLE,
    queryKey: ['versions', slug, 'files', commit],
    queryFn: async ({ signal }): Promise<GitTree> =>
      GitTreeSchema.parse(await request(`${pageUrl(slug)}/versions/${commit}/files`, { signal })),
  })

/** The bytes of a file by blob SHA. A Blob, because the browser may keep it out of the memory of the tab. */
export const blobQuery = (sha: string) =>
  queryOptions({
    ...IMMUTABLE,
    queryKey: ['blobs', sha],
    queryFn: async ({ signal }): Promise<Blob> => {
      const response = await fetch(`/api/blobs/${sha}`, { signal, credentials: 'same-origin' })
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null
        const code = body?.error?.code
        throw new ApiError(response.status, typeof code === 'string' ? code : `http_${response.status}`)
      }
      return response.blob()
    },
    gcTime: 60_000,
  })

export interface TextComparison {
  oldSha: string | null
  newSha: string | null
  kind: SourceKind
  maxRows: number
}

/** The comparison of two versions of a text file, done in a Web Worker. */
export const textDiffQuery = ({ oldSha, newSha, kind, maxRows }: TextComparison) =>
  queryOptions({
    ...IMMUTABLE,
    queryKey: ['blobs', 'diff', oldSha, newSha, kind, maxRows],
    queryFn: async ({ client, signal }): Promise<CompareResult> => {
      const load = (sha: string | null) => (sha ? client.fetchQuery(blobQuery(sha)) : null)
      const [oldBlob, newBlob] = await Promise.all([load(oldSha), load(newSha)])
      return compareFiles({ oldBlob, newBlob, kind, maxRows }, signal)
    },
    // The blobs have retried already.
    retry: false,
    gcTime: 60_000,
  })

/** The restores of a page, also after their dialog was closed; the key of one ends with the version it brings back. */
export const restoreKey = (slug: string) => ['pages', slug, 'restore'] as const

/** Makes a new version with the content of an old one; nothing is overwritten. */
export function restoreVersion(
  slug: string,
  commit: string,
  customerChange: CustomerChange | null = null,
  customer: CustomerNames | null = null,
  deleteCopiesFor: string[] | null = null,
): Promise<CommitResponse> {
  const body = {
    commit,
    ...(customerChange && { customerChange, ...(customer && { customer }) }),
    ...(deleteCopiesFor && { deleteCopiesFor }),
  } satisfies Restore
  return sendJson<CommitResponse>('POST', `${pageUrl(slug)}/restore`, body)
}
