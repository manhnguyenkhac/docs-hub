import { AccessLogResponseSchema, type AccessLogSearch } from '@docs-hub/shared'
import { infiniteQueryOptions } from '@tanstack/react-query'
import { ApiError, request } from './api'

// The typed client of GET /api/access-log (contract in @docs-hub/shared access-log.ts).

/** The log with these filters, newest first, one answer at a time. */
export const accessLogQuery = ({ slug, kind }: AccessLogSearch) =>
  infiniteQueryOptions({
    queryKey: ['access-log', slug ?? null, kind ?? null],
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams()
      if (slug) query.set('slug', slug)
      if (kind) query.set('kind', kind)
      if (pageParam) query.set('before', pageParam)
      return AccessLogResponseSchema.parse(await request(`/api/access-log?${query}`, { signal }))
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    staleTime: 30_000,
    // Not at every glance at the app: this reads every loaded part again, and one kind over all pages has no index, so
    // after a long flood of refusals each reading costs D1 up to 60,000 rows of a daily limit that the gate shares.
    refetchOnWindowFocus: false,
    retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
  })
