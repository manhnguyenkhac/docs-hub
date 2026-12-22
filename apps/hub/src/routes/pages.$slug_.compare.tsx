import { isValidSlug } from '@docs-hub/shared'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, notFound, useNavigate } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Screen, ScreenHeader } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { ComparedFiles } from '@/components/versions/compared-files'
import { VersionPicker } from '@/components/versions/version-picker'
import { ApiError, pagesQuery } from '@/lib/api'
import { versionFilesQuery, versionsQuery } from '@/lib/api-versions'
import { ensureOwner } from '@/lib/guard'
import { type CompareSearch, parseCompareSearch } from '@/lib/versions/compare-search'
import { loadErrorMessage } from '@/lib/versions/errors'
import { flattenVersions, previousVersion } from '@/lib/versions/history'
import { useSessionEnd } from '@/lib/versions/use-session-end'

export const Route = createFileRoute('/pages/$slug_/compare')({
  validateSearch: (search: Record<string, unknown>): CompareSearch => parseCompareSearch(search),
  beforeLoad: async ({ context, params }) => {
    if (!isValidSlug(params.slug)) throw notFound()
    await ensureOwner(context.queryClient)
  },
  component: CompareScreen,
  notFoundComponent: () => (
    <Screen>
      <ScreenHeader title="Không tìm thấy trang" />
    </Screen>
  ),
})

/** Two versions of a page side by side in time: which files differ and what changed in them (T4.4). */
function CompareScreen() {
  const { slug } = Route.useParams()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const title = useQuery(pagesQuery).data?.pages.find((page) => page.slug === slug)?.title ?? slug
  const list = useInfiniteQuery(versionsQuery(slug))
  const versions = useMemo(() => flattenVersions(list.data?.pages ?? []), [list.data])
  useSessionEnd(list.error)

  // Without a choice in the URL: the newest version, against the one before it.
  const to = search.to ?? versions[0]?.commit
  const from = search.from ?? (to && previousVersion(versions, to)?.commit)

  const toIsKnown = versions.some((version) => version.commit === to)
  // A commit that may not be a version of the page: the hub says so at once when it has no files of the page, instead
  // of after the whole history. The comparison needs the same files.
  const asking = list.isSuccess && !from && to !== undefined && !toIsKnown
  const toFiles = useQuery({ ...versionFilesQuery(slug, to ?? ''), enabled: asking })
  const missing = asking && toFiles.error instanceof ApiError && toFiles.error.status === 404

  // No version before `to` is loaded: it, or `to` itself, is on a later page of the list.
  const { hasNextPage, isFetching, isError, fetchNextPage } = list
  const searching = !from && to !== undefined && hasNextPage && !missing
  const waiting = asking && toFiles.isPending
  useEffect(() => {
    if (searching && !waiting && !isFetching && !isError) void fetchNextPage()
  }, [searching, waiting, isFetching, isError, fetchNextPage])

  // The URL always names both versions, so that it can be reloaded and shared.
  useEffect(() => {
    if (from && to && (search.from !== from || search.to !== to)) void navigate({ search: { from, to }, replace: true })
  }, [from, to, search.from, search.to, navigate])

  return (
    <Screen>
      <header>
        <Link
          to="/pages/$slug"
          params={{ slug }}
          className="-ml-2 inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-xl px-2 text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
        </Link>
        <h1 className="mt-1 font-semibold text-2xl leading-tight">So sánh phiên bản</h1>
      </header>
      {list.isPending && !(from && to) ? (
        <div aria-busy="true" className="mt-6 h-40 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải danh sách phiên bản…</span>
        </div>
      ) : (
        <VersionPicker
          slug={slug}
          versions={versions}
          from={from}
          to={to}
          hasMore={hasNextPage}
          loadingMore={list.isFetchingNextPage}
          onLoadMore={() => void fetchNextPage()}
          onChange={(patch) => void navigate({ search: { from, to, ...patch }, replace: true })}
        />
      )}
      {isError && (
        <>
          <ErrorAlert message={loadErrorMessage(list.error, 'danh sách phiên bản')} className="mt-4" />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={isFetching}
            onClick={() => void (list.isFetchNextPageError ? fetchNextPage() : list.refetch())}
          >
            Thử lại
          </Button>
        </>
      )}
      {from && to ? (
        // The key gives every pair of versions its own open files.
        <ComparedFiles key={`${from}-${to}`} slug={slug} from={from} to={to} />
      ) : (
        list.isSuccess && (
          <p
            role="status"
            className="mt-6 rounded-2xl border border-border border-dashed p-6 text-center text-muted-foreground text-sm"
          >
            {searching
              ? 'Đang tìm phiên bản trước đó…'
              : versions.length < 2
                ? 'Trang chưa có hai phiên bản để so sánh.'
                : toIsKnown
                  ? 'Đây là phiên bản đầu tiên, không có bản trước nó. Chọn hai phiên bản ở trên để so sánh.'
                  : 'Không có phiên bản này trong lịch sử của trang. Chọn hai phiên bản ở trên để so sánh.'}
          </p>
        )
      )}
    </Screen>
  )
}
