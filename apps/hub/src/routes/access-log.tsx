import {
  ACCESS_KIND_LABELS,
  ACCESS_LOG_DAYS,
  ACCESS_LOG_KINDS,
  type AccessLogSearch,
  DENIED_LOG_DAYS,
  DENIED_ROWS_PER_MINUTE,
  parseAccessLogSearch,
  VISIT_MERGE_MINUTES,
} from '@docs-hub/shared'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { type ReactNode, useId, useMemo, useRef } from 'react'
import { AccessLogList } from '@/components/access-log-list'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { FOCUS_RING, SELECT_CLASS } from '@/components/form-styles'
import { Screen, ScreenHeader } from '@/components/screen'
import { StaleNotice } from '@/components/stale-notice'
import { Button, buttonVariants } from '@/components/ui/button'
import { groupByDay } from '@/lib/access-log'
import { pagesQuery } from '@/lib/api'
import { errorText } from '@/lib/api-access'
import { accessLogQuery } from '@/lib/api-access-log'
import { ensureOwner } from '@/lib/guard'
import { useFocusLater } from '@/lib/use-focus-later'
import { useSessionEnd } from '@/lib/versions/use-session-end'

export const Route = createFileRoute('/access-log')({
  validateSearch: (search: Record<string, unknown>): AccessLogSearch => parseAccessLogSearch(search),
  beforeLoad: ({ context }) => ensureOwner(context.queryClient),
  component: AccessLogScreen,
})

const collator = new Intl.Collator('vi')

/** Who opened the pages that are not public and who was refused (T4.8), of every page or of one. */
function AccessLogScreen() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const log = useInfiniteQuery(accessLogQuery(search))
  useSessionEnd(log.error)
  const pages = useQuery(pagesQuery).data?.pages
  const page = pages?.find(({ slug }) => slug === search.slug)
  const options = useMemo(
    () => (pages ?? []).map(({ slug, title }) => [slug, title] as const).sort((a, b) => collator.compare(a[1], b[1])),
    [pages],
  )
  const entries = useMemo(() => log.data?.pages.flatMap((part) => part.entries) ?? [], [log.data])
  // The days are named as of the last reading; their dates stay right in a list left open over midnight.
  const days = useMemo(() => groupByDay(entries, log.dataUpdatedAt), [entries, log.dataUpdatedAt])
  const end = useRef<HTMLParagraphElement>(null)
  const focusLater = useFocusLater()

  const filtered = search.slug !== undefined || search.kind !== undefined
  const setFilter = (patch: AccessLogSearch) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true })
  const loadMore = async () => {
    const { hasNextPage } = await log.fetchNextPage()
    // The button is gone after the last part.
    if (!hasNextPage) focusLater(() => end.current)
  }

  return (
    <Screen>
      <ScreenHeader title="Nhật ký truy cập">
        <p className="mt-1 text-muted-foreground text-sm">
          Ai đã mở các trang không công khai và ai bị từ chối. Giữ {ACCESS_LOG_DAYS} ngày, lượt bị từ chối{' '}
          {DENIED_LOG_DAYS} ngày.
        </p>
      </ScreenHeader>
      <AboutLog />
      <search className="mt-2 grid grid-cols-2 gap-2">
        <Filter label="Trang" value={search.slug} onChange={(slug) => setFilter({ slug })}>
          <option value="">Tất cả trang</option>
          {/* A page that was removed, or the catalog is not here. */}
          {search.slug && !page && <option value={search.slug}>{search.slug}</option>}
          {options.map(([slug, title]) => (
            <option key={slug} value={slug}>
              {title}
            </option>
          ))}
        </Filter>
        <Filter
          label="Loại lượt"
          value={search.kind}
          onChange={(kind) => setFilter({ kind: kind as AccessLogSearch['kind'] })}
        >
          <option value="">Tất cả</option>
          {ACCESS_LOG_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {ACCESS_KIND_LABELS[kind]}
            </option>
          ))}
        </Filter>
      </search>

      <div className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <p aria-live="polite" className="text-muted-foreground text-sm">
          {log.data && entries.length > 0 && `${entries.length} lượt${log.hasNextPage ? ' mới nhất' : ''}`}
        </p>
        {page && (
          <Link
            to="/pages/$slug"
            params={{ slug: page.slug }}
            className={cn(buttonVariants({ variant: 'ghost' }), '-mr-3 min-h-11')}
          >
            Quản lý trang này
          </Link>
        )}
      </div>
      <StaleNotice
        show={log.isRefetchError}
        what="nhật ký dưới đây"
        checking={log.isFetching}
        onCheck={() => void log.refetch()}
        className="mb-4"
      />

      {log.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-3">
          <span className="sr-only">Đang tải nhật ký…</span>
          {[0, 1, 2, 3].map((key) => (
            <div key={key} className="h-16 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none" />
          ))}
        </div>
      ) : !log.data ? (
        <>
          <ErrorAlert message={errorText(log.error, 'Không tải được nhật ký truy cập.')} />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={log.isFetching}
            onClick={() => void log.refetch()}
          >
            Thử lại
          </Button>
        </>
      ) : entries.length === 0 ? (
        <div className="rounded-2xl border border-border border-dashed p-6 text-center">
          <p className="font-medium">
            {filtered ? 'Không có lượt nào được ghi khớp bộ lọc.' : 'Chưa có lượt nào được ghi.'}
          </p>
          <p className="mt-1 text-muted-foreground text-sm">
            {page?.visibility === 'public'
              ? 'Trang đang ở mức Công khai nên các lượt mở không được ghi.'
              : 'Chưa chắc là không ai mở: xem “Nhật ký ghi những gì?” ở trên.'}
          </p>
          {filtered && (
            <Button
              variant="outline"
              className="mt-3 min-h-11 px-4"
              onClick={() => setFilter({ slug: undefined, kind: undefined })}
            >
              Xoá bộ lọc
            </Button>
          )}
        </div>
      ) : (
        <>
          <AccessLogList days={days} ofOnePage={search.slug !== undefined} />
          <ErrorAlert
            message={log.isFetchNextPageError ? errorText(log.error, 'Không tải được các lượt cũ hơn.') : null}
            className="mt-3 empty:mt-0"
          />
          {log.hasNextPage ? (
            <Button
              variant="outline"
              className="mt-3 min-h-11 w-full px-4"
              disabled={log.isFetchingNextPage}
              focusableWhenDisabled
              onClick={() => void loadMore()}
            >
              {log.isFetchingNextPage ? 'Đang tải…' : 'Tải thêm'}
            </Button>
          ) : (
            <p ref={end} tabIndex={-1} className={`mt-4 text-center text-muted-foreground text-sm ${FOCUS_RING}`}>
              Đã hết nhật ký.
            </p>
          )}
        </>
      )}
    </Screen>
  )
}

/**
 * What has no row and what a row means, from the rules of the gate (apps/gate/src/server/access-log.ts and gate.ts,
 * D-64). The owner looks here to judge whether a leaked link was used: no row must not read as "nobody".
 */
function AboutLog() {
  return (
    <details className="mt-1">
      <DisclosureSummary>Nhật ký ghi những gì?</DisclosureSummary>
      <div className="mb-3 text-muted-foreground text-sm">
        <p>Không có dòng nào chưa chắc là không ai mở. Nhật ký bỏ qua:</p>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
          <li>lượt mở trang ở mức Công khai;</li>
          <li>script và công cụ tải không mở trang như trình duyệt;</li>
          <li>file không phải HTML (PDF, ảnh…) do người đã vào được mở;</li>
          <li>lượt thử mật khẩu khi form đang bị khoá, và mật khẩu sai trong cùng phút mạng đó vừa bị từ chối;</li>
          <li>lượt bị từ chối quá {DENIED_ROWS_PER_MINUTE} lượt mỗi phút, tính chung mọi trang.</li>
        </ul>
        <p className="mt-3">Cách đọc các dòng:</p>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
          <li>
            Người vào được chỉ có một dòng trong {VISIT_MERGE_MINUTES} phút cho mỗi trang, mạng và cách vào, với đường
            dẫn mở đầu tiên. Lượt bị từ chối thì một mạng có thể có nhiều dòng.
          </li>
          <li>
            “{ACCESS_KIND_LABELS.denied}” gồm cả người vừa thấy form mật khẩu và chính bạn khi mở thẳng trang mà chưa
            qua hub, nên ngay sau đó thường có một lượt vào được.
          </li>
          <li>Không có tên, thiết bị hay địa chỉ IP của người mở.</li>
        </ul>
      </div>
    </details>
  )
}

function Filter({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string | undefined
  onChange: (value: string | undefined) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      <select
        id={id}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
        className={`${SELECT_CLASS} truncate`}
      >
        {children}
      </select>
    </div>
  )
}
