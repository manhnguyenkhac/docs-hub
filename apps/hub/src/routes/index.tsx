import {
  type CatalogPage,
  type CatalogSearch,
  isStale,
  matchesSearch,
  PAGE_STATUSES,
  PAGE_TYPES,
  parseCatalogSearch,
  STATUS_LABELS,
  TYPE_LABELS,
} from '@docs-hub/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { LogOut, Search, Settings, Upload } from 'lucide-react'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { PageCard } from '@/components/page-card'
import { SavedCopyNotice } from '@/components/saved-copy-notice'
import { Screen } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { ApiError, meQuery, pagesQuery, request, signOut } from '@/lib/api'
import { answerLost, errorText, isOffline, NotSent, OutcomeUnknown } from '@/lib/api-access'
import { label } from '@/lib/catalog-labels'
import { rememberCatalogSearch } from '@/lib/catalog-memory'
import { ensureOwner } from '@/lib/guard'
import { useOpenGuard } from '@/lib/open-guard'
import { forgetSavedCatalog } from '@/lib/saved-catalog'
import { useDocumentTitle } from '@/lib/use-document-title'

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): CatalogSearch => parseCatalogSearch(search),
  beforeLoad: ({ context }) => ensureOwner(context.queryClient),
  component: CatalogScreen,
})

const collator = new Intl.Collator('vi')
/** Typing updates the list at once; the URL (for reload and sharing the view) follows after a short pause. */
const URL_DELAY_MS = 300

function filterPages(pages: CatalogPage[], search: CatalogSearch, query: string): CatalogPage[] {
  return pages.filter(
    (page) =>
      (search.type === undefined || page.type === search.type) &&
      (search.status === undefined || page.status === search.status) &&
      (search.project === undefined || page.project === search.project) &&
      matchesSearch(page.searchText, query),
  )
}

function CatalogScreen() {
  useDocumentTitle()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: '/' })
  const queryClient = useQueryClient()
  const pages = useQuery(pagesQuery)
  const open = useOpenGuard()
  useEffect(() => rememberCatalogSearch(search), [search])
  const [query, setQuery] = useState(search.q ?? '')
  // The staleness clock is read once per visit: a day boundary passing while the screen is open does not matter.
  const [now] = useState(() => Date.now())
  /** The last `q` this screen wrote to the URL; any other change of `q` came from outside (a link, back/forward). */
  const written = useRef(search.q)

  useEffect(() => {
    if (search.q === written.current) return
    written.current = search.q
    setQuery(search.q ?? '')
  }, [search.q])

  // Keep the URL in step with the search box without a navigation per keystroke (Vietnamese input composes words).
  useEffect(() => {
    const q = query.trim() || undefined
    if (q === search.q) return
    const timer = setTimeout(() => {
      written.current = q
      void navigate({ search: (previous) => ({ ...previous, q }), replace: true })
    }, URL_DELAY_MS)
    return () => clearTimeout(timer)
  }, [query, search.q, navigate])

  // The session ended while the hub was open: back to the login screen.
  useEffect(() => {
    if (pages.error instanceof ApiError && pages.error.status === 401) {
      queryClient.removeQueries({ queryKey: meQuery.queryKey })
      void navigate({ to: '/login' })
    }
  }, [pages.error, queryClient, navigate])

  const all = pages.data?.pages
  const projects = useMemo(() => [...new Set(all?.map((page) => page.project))].sort(collator.compare), [all])
  const visible = useMemo(() => (all ? filterPages(all, search, query) : []), [all, search, query])
  const filtered = query.trim() !== '' || search.type !== undefined || search.status !== undefined || !!search.project

  const setFilter = (patch: Partial<CatalogSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true })
  const clearFilters = () => {
    written.current = undefined
    setQuery('')
    void navigate({ search: {}, replace: true })
  }
  const sessionEnded = pages.error instanceof ApiError && pages.error.status === 401
  const offline = pages.error instanceof TypeError || (pages.isError && !navigator.onLine)
  /** A refresh failed: the list loaded before stays, marked as possibly old. */
  const refreshFailed = pages.isError && pages.data !== undefined && !sessionEnded

  return (
    <Screen>
      <CatalogHeader />
      <search className="mt-4 block">
        <SearchBox value={query} onChange={setQuery} />
        {/* Side by side at the usual text size, one below the other when larger text leaves no room for their values. */}
        <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] gap-2">
          <FilterSelect
            label="Loại"
            value={search.type}
            allLabel="Tất cả"
            options={PAGE_TYPES.map((type) => [type, label(TYPE_LABELS, type)])}
            onChange={(type) => setFilter({ type: type as CatalogSearch['type'] })}
          />
          <FilterSelect
            label="Trạng thái"
            value={search.status}
            allLabel="Tất cả"
            options={PAGE_STATUSES.map((status) => [status, label(STATUS_LABELS, status)])}
            onChange={(status) => setFilter({ status: status as CatalogSearch['status'] })}
          />
          <FilterSelect
            label="Dự án"
            value={search.project}
            allLabel="Tất cả"
            options={[
              ...(search.project && !projects.includes(search.project) ? [search.project] : []),
              ...projects,
            ].map((project) => [project, project])}
            onChange={(project) => setFilter({ project })}
          />
        </div>
      </search>

      <section aria-labelledby="catalog-heading" className="mt-5">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <h2 id="catalog-heading" className="font-semibold text-lg">
            Danh mục
          </h2>
          <p aria-live="polite" className="text-muted-foreground text-sm">
            {all ? (filtered ? `${visible.length} / ${all.length} trang` : `${all.length} trang`) : ''}
          </p>
        </div>
        <SavedCopyNotice
          savedAt={pages.data?.savedAt}
          onRetry={() => void pages.refetch()}
          retrying={pages.isFetching}
          className="mt-1"
        />
        <ErrorAlert message={open.message} className="mt-1 empty:mt-0" />
        {/* Only below a list that was loaded: without one, CatalogBody says what went wrong. */}
        {pages.data && (
          <ErrorAlert
            message={
              !refreshFailed
                ? null
                : offline
                  ? 'Không có kết nối mạng nên danh mục chưa được làm mới. Danh sách dưới đây có thể đã cũ.'
                  : 'Không làm mới được danh mục. Danh sách dưới đây có thể đã cũ.'
            }
            className="mt-1 empty:mt-0"
          />
        )}
        {refreshFailed && (
          <Button
            variant="outline"
            className="mt-2 min-h-11 px-4"
            disabled={pages.isFetching}
            onClick={() => void pages.refetch()}
          >
            Thử lại
          </Button>
        )}
        <CatalogBody
          state={
            pages.isPending || sessionEnded
              ? 'loading'
              : pages.isError && !pages.data
                ? offline
                  ? 'offline'
                  : 'error'
                : 'ready'
          }
          onRetry={() => void pages.refetch()}
          retrying={pages.isFetching}
          total={all?.length ?? 0}
          shown={visible.length}
          filtered={filtered}
          onClear={clearFilters}
        >
          {/* Each card opens its page through /go/: offline that would end on the browser's error page. */}
          <ul className="mt-3 flex min-w-0 flex-col gap-3" onClickCapture={open.guard}>
            {visible.map((page) => (
              <li key={page.slug} className="min-w-0">
                <PageCard page={page} stale={isStale(page.verifiedAt, now)} />
              </li>
            ))}
          </ul>
        </CatalogBody>
      </section>
    </Screen>
  )
}

function CatalogHeader() {
  // No suspense: offline there is no answer, and the header must still show.
  const { data: me } = useQuery(meQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const leave = useMutation({
    mutationFn: async () => {
      if (isOffline()) {
        // Nothing can be sent, but the owner asked to leave this device: the saved catalog goes all the same.
        await forgetSavedCatalog()
        throw new NotSent()
      }
      try {
        await signOut()
      } catch (error) {
        if (!answerLost(error)) throw error
        // The answer was lost: the sign-out went through when the hub no longer knows this device.
        const signedIn = await request('/api/me').then(
          () => true,
          (failure) => (failure instanceof ApiError && failure.status === 401 ? false : null),
        )
        if (signedIn === null) throw new OutcomeUnknown(false, error)
        // Not signed out: say so, not "no network" (the hub just answered).
        if (signedIn) throw new Error('Still signed in', { cause: error })
      }
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: meQuery.queryKey })
      queryClient.removeQueries({ queryKey: pagesQuery.queryKey })
      await navigate({ to: '/login' })
    },
  })

  return (
    <header>
      {/* One line from 360 px on; on a narrower screen the buttons go under the title. */}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h1 className="whitespace-nowrap font-semibold text-xl sm:text-2xl">docs-hub</h1>
        <nav aria-label="Chính" className="flex flex-wrap items-center sm:gap-1">
          <Link to="/publish" className={cn(buttonVariants(), 'min-h-11 px-3 sm:px-4')}>
            <Upload aria-hidden="true" />
            Đăng trang
          </Link>
          <Link
            to="/settings"
            aria-label="Cài đặt"
            className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-11')}
          >
            <Settings aria-hidden="true" />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="Đăng xuất"
            disabled={leave.isPending}
            onClick={() => leave.mutate()}
            title={me && `Đăng xuất ${me.name}`}
          >
            <LogOut aria-hidden="true" />
          </Button>
        </nav>
      </div>
      <ErrorAlert
        message={
          !leave.isError
            ? null
            : leave.error instanceof NotSent
              ? 'Không có kết nối mạng, chưa gửi gì nên chưa đăng xuất được. Kiểm tra mạng rồi thử lại.'
              : leave.error instanceof OutcomeUnknown
                ? 'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ đã đăng xuất chưa. Đăng xuất lại cũng an toàn.'
                : errorText(leave.error, 'Không đăng xuất được.')
        }
        className="mt-4 empty:mt-0"
      />
    </header>
  )
}

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId()
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">
        Tìm trang
      </label>
      <Search
        aria-hidden="true"
        className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3.5 size-4 text-muted-foreground"
      />
      <input
        id={id}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Tìm theo tiêu đề, dự án, thẻ…"
        autoComplete="off"
        enterKeyHint="search"
        className="h-12 w-full rounded-4xl border border-border bg-input/30 pr-4 pl-10 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />
    </div>
  )
}

function FilterSelect({
  label: text,
  value,
  allLabel,
  options,
  onChange,
}: {
  label: string
  value: string | undefined
  allLabel: string
  options: [string, string][]
  onChange: (value: string | undefined) => void
}) {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {text}
      </label>
      <select
        id={id}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
        className="h-11 w-full min-w-0 truncate rounded-xl border border-border bg-input/30 px-2 text-sm focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2"
      >
        <option value="">{allLabel}</option>
        {options.map(([optionValue, optionLabel]) => (
          <option key={optionValue} value={optionValue}>
            {optionLabel}
          </option>
        ))}
      </select>
    </div>
  )
}

function CatalogBody({
  state,
  onRetry,
  retrying,
  total,
  shown,
  filtered,
  onClear,
  children,
}: {
  state: 'loading' | 'error' | 'offline' | 'ready'
  onRetry: () => void
  retrying: boolean
  total: number
  shown: number
  filtered: boolean
  onClear: () => void
  children: ReactNode
}) {
  if (state === 'loading') {
    return (
      <div aria-busy="true" className="mt-3 flex flex-col gap-3">
        <span className="sr-only">Đang tải danh mục…</span>
        {[0, 1, 2].map((key) => (
          <div key={key} className="h-28 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none" />
        ))}
      </div>
    )
  }
  if (state === 'error' || state === 'offline') {
    return (
      <div className="mt-3">
        <ErrorAlert
          message={
            state === 'offline'
              ? 'Không có kết nối mạng. Kiểm tra mạng rồi thử lại.'
              : 'Không tải được danh mục. Vui lòng thử lại.'
          }
        />
        <Button variant="outline" className="mt-3 min-h-11 px-4" disabled={retrying} onClick={onRetry}>
          Thử lại
        </Button>
      </div>
    )
  }
  if (total === 0) {
    return (
      <div className="mt-3 rounded-2xl border border-border border-dashed p-6 text-center">
        <p className="font-medium">Chưa có trang nào.</p>
        <p className="mt-1 text-muted-foreground text-sm">
          Trang trong repo nội dung sẽ hiện ở đây sau lần push tiếp theo.
        </p>
      </div>
    )
  }
  if (shown === 0) {
    return (
      <div className="mt-3 rounded-2xl border border-border border-dashed p-6 text-center">
        <p className="font-medium">Không có trang nào khớp.</p>
        <Button variant="outline" className="mt-3 min-h-11 px-4" onClick={onClear}>
          Xoá bộ lọc
        </Button>
      </div>
    )
  }
  return (
    <>
      {children}
      {filtered && (
        <div className="mt-4 flex justify-center">
          <Button variant="ghost" className="min-h-11 px-4" onClick={onClear}>
            Xoá bộ lọc
          </Button>
        </div>
      )}
    </>
  )
}
