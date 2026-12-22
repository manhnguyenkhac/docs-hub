import { isValidSlug, TYPE_LABELS } from '@docs-hub/shared'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { cn } from 'cn'
import { ExternalLink } from 'lucide-react'
import { Fragment } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { AccessSection } from '@/components/page/access-section'
import { DataSection } from '@/components/page/data-section'
import { MetaSection } from '@/components/page/meta-section'
import { VersionsSection } from '@/components/page/versions-section'
import { SavedCopyNotice } from '@/components/saved-copy-notice'
import { Screen, ScreenHeader } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { pagesQuery } from '@/lib/api'
import { label } from '@/lib/catalog-labels'
import { ensureOwner } from '@/lib/guard'
import { useOpenGuard } from '@/lib/open-guard'

export const Route = createFileRoute('/pages/$slug')({
  beforeLoad: async ({ context, params }) => {
    if (!isValidSlug(params.slug)) throw notFound()
    await ensureOwner(context.queryClient)
  },
  component: PageScreen,
  notFoundComponent: () => <MissingPage />,
})

function MissingPage() {
  return (
    <Screen>
      <ScreenHeader title="Không tìm thấy trang" />
      <p className="mt-2 text-muted-foreground">Trang này không có trong danh mục.</p>
    </Screen>
  )
}

/** Everything about one page: how to open it, who may see it, its versions and its page.json. */
function PageScreen() {
  const { slug } = Route.useParams()
  const pages = useQuery(pagesQuery)
  const open = useOpenGuard()
  const page = pages.data?.pages.find((entry) => entry.slug === slug)
  const savedAt = pages.data?.savedAt

  // A page that is not in the catalog yet may be in the one on its way (a page just published).
  if (pages.isPending || (!page && pages.isFetching)) {
    return (
      <Screen>
        <div aria-busy="true" className="mt-12 h-40 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải trang…</span>
        </div>
      </Screen>
    )
  }
  if (pages.isError && !page) {
    return (
      <Screen>
        <ScreenHeader title={slug} />
        <ErrorAlert message="Không tải được thông tin trang. Vui lòng thử lại." className="mt-4" />
        <Button
          variant="outline"
          className="mt-3 min-h-11 px-4"
          disabled={pages.isFetching}
          onClick={() => void pages.refetch()}
        >
          Thử lại
        </Button>
      </Screen>
    )
  }
  if (!page && savedAt !== undefined) {
    return (
      <Screen>
        <ScreenHeader title={slug} />
        <SavedCopyNotice
          savedAt={savedAt}
          onRetry={() => void pages.refetch()}
          retrying={pages.isFetching}
          className="mt-4"
        />
        <p className="mt-3 text-muted-foreground">
          Bản danh mục đã lưu trên máy này không có trang này. Có thể trang được thêm sau lần lưu đó.
        </p>
      </Screen>
    )
  }
  if (!page) return <MissingPage />

  return (
    <Screen>
      <ScreenHeader title={page.title}>
        <p className="mt-1 text-muted-foreground text-sm [overflow-wrap:anywhere]">
          {[label(TYPE_LABELS, page.type), page.project, page.customer, page.slug].filter(Boolean).join(' · ')}
        </p>
        {/* A page that was taken down opens for nobody, the owner included. */}
        {page.visibility !== 'gone' && (
          <a href={`/go/${page.slug}`} className={cn(buttonVariants(), 'mt-4 min-h-11 px-5')} onClick={open.guard}>
            <ExternalLink aria-hidden="true" />
            Mở trang
          </a>
        )}
        <ErrorAlert message={open.message} className="mt-3 empty:mt-0" />
      </ScreenHeader>
      {/* Without a network: what the header says comes from the catalog saved on this device. */}
      <SavedCopyNotice
        savedAt={savedAt}
        onRetry={() => void pages.refetch()}
        retrying={pages.isFetching}
        className="mt-4"
      />
      {/* Another page starts from scratch: no password, link or form of the one before stays on screen. */}
      <Fragment key={page.slug}>
        <AccessSection page={page} />
        <DataSection page={page} />
        <VersionsSection page={page} />
        <MetaSection page={page} />
      </Fragment>
    </Screen>
  )
}
