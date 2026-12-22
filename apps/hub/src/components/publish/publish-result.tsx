import type { AccessReset } from '@docs-hub/shared'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { CircleAlert, CircleCheck, ExternalLink, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { pagesQuery } from '@/lib/api'
import { accessResetText, newPageAccessText } from '@/lib/customer-outcome'
import { useOpenGuard } from '@/lib/open-guard'
import { PROGRESS_TEXT } from '@/lib/versions/labels'
import { type DeployProgress, useDeployProgress } from '@/lib/versions/use-followed-versions'
import { Notice } from './notice'

/**
 * The hub adds a page to the catalog before it answers the commit. When that failed, GitHub's push event does it a few
 * seconds later, or else the hub's own check every 15 minutes: too long to wait here.
 */
const CATALOG_POLL_MS = 5_000
const CATALOG_WAIT_MS = 60_000

export interface Published {
  slug: string
  title: string
  commit: string
  /** The page went to another customer: whether the hub reset its access and deleted its saved app data already. */
  accessReset?: AccessReset | undefined
}

/** What was published and how it gets to the visitors, followed until the page can be opened. */
export function PublishResult({
  slug,
  title,
  commit,
  isNew,
  accessReset,
  onAgain,
}: Published & { isNew: boolean; onAgain: () => void }) {
  const listed = (pages: { slug: string }[] | undefined) => pages?.some((page) => page.slug === slug) ?? false
  const [gaveUp, setGaveUp] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setGaveUp(true), CATALOG_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  const pages = useQuery({
    ...pagesQuery,
    refetchInterval: (query) => (gaveUp || listed(query.state.data?.pages) ? false : CATALOG_POLL_MS),
  })
  const missing = isNew && !listed(pages.data?.pages)
  const gone = pages.data?.pages.find((page) => page.slug === slug)?.visibility === 'gone'
  const progress = useDeployProgress(slug, gone ? null : commit)
  const open = progress === 'live' || progress === 'replaced'
  // Without a network the link would leave the hub for the browser's error page.
  const opener = useOpenGuard()

  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  return (
    <section aria-labelledby="result-heading" className="mt-6 min-w-0 rounded-2xl border border-border bg-card p-4">
      <h2
        ref={heading}
        id="result-heading"
        tabIndex={-1}
        className="flex items-center gap-2 font-semibold text-lg outline-none"
      >
        <CircleCheck aria-hidden="true" className="size-5 shrink-0" />
        {isNew ? 'Đã đăng trang' : 'Đã đăng phiên bản mới'}
      </h2>
      <p className="mt-1 font-medium [overflow-wrap:anywhere]">{title}</p>
      <p className="mt-2 text-muted-foreground text-sm">
        Nội dung đã lưu trên GitHub.
        {/* A new page may take the address of an earlier one: the hub resets what that one left (D-41). */}
        {isNew
          ? accessReset !== 'pending' && ` ${newPageAccessText()}`
          : accessReset === 'done' && ` ${accessResetText(accessReset, gone)}`}
      </p>
      {/* Something the owner has to do now, not a remark. */}
      {accessReset === 'pending' && (
        <div className="mt-3">
          <Notice tone="warning">{isNew ? newPageAccessText(accessReset) : accessResetText(accessReset, gone)}</Notice>
        </div>
      )}
      <p role="status" className="mt-3 flex min-w-0 items-start gap-2 text-sm">
        {progress ? (
          <>
            <ProgressIcon progress={progress} />
            {PROGRESS_TEXT[progress]}
          </>
        ) : (
          'Trang vẫn ở trạng thái Đã gỡ.'
        )}
      </p>
      <p role="status" className="mt-2 text-sm empty:sr-only">
        {missing &&
          (gaveUp
            ? 'Trang chưa hiện trong danh mục. Hub tự kiểm tra lại 15 phút một lần; nội dung đã lưu nên không cần đăng lại.'
            : 'Đang chờ trang hiện trong danh mục…')}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          to="/pages/$slug"
          params={{ slug }}
          className={cn(buttonVariants({ variant: open ? 'outline' : 'default' }), 'min-h-11 px-5')}
        >
          Xem thông tin trang
        </Link>
        <Button variant="outline" className="min-h-11 px-4" onClick={onAgain}>
          Đăng trang khác
        </Button>
        {/* Last, so that the buttons above do not move under a finger when it appears. */}
        {open && (
          <a href={`/go/${slug}`} className={cn(buttonVariants(), 'min-h-11 px-5')} onClick={opener.guard}>
            <ExternalLink aria-hidden="true" />
            Mở trang
          </a>
        )}
      </div>
      <ErrorAlert message={opener.message} className="mt-3 empty:mt-0" />
    </section>
  )
}

function ProgressIcon({ progress }: { progress: DeployProgress }) {
  if (progress === 'waiting') {
    return (
      <LoaderCircle
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
      />
    )
  }
  if (progress === 'live' || progress === 'replaced') {
    return <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
  }
  const color = progress === 'failed' ? 'text-destructive' : 'text-muted-foreground'
  return <CircleAlert aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${color}`} />
}
