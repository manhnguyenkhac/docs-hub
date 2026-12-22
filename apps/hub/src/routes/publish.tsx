import { isValidSlug } from '@docs-hub/shared'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { useState } from 'react'
import { z } from 'zod'
import { ErrorAlert } from '@/components/error-alert'
import { PublishForm } from '@/components/publish/publish-form'
import { PublishResult } from '@/components/publish/publish-result'
import { Screen, ScreenHeader } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { pagesQuery } from '@/lib/api'
import { pageMetaQuery } from '@/lib/api-publish'
import { ensureOwner } from '@/lib/guard'
import { errorCode, errorMessage } from '@/lib/publish-errors'

const PublishSearchSchema = z.object({
  /** The page that gets a new version; without it the screen makes a new page. */
  slug: z
    .preprocess((value) => (typeof value === 'number' ? String(value) : value), z.string().refine(isValidSlug))
    .optional()
    .catch(undefined),
})

export const Route = createFileRoute('/publish')({
  validateSearch: PublishSearchSchema,
  beforeLoad: ({ context }) => ensureOwner(context.queryClient),
  component: PublishScreen,
})

function PublishScreen() {
  const { slug } = Route.useSearch()
  // A new key gives the next page or version a fresh form.
  return slug ? <NewVersion key={slug} slug={slug} /> : <NewPage key="new" />
}

type Published = { slug: string; title: string; commit: string; transferred: boolean } | null

function NewPage() {
  const [published, setPublished] = useState<Published>(null)
  return (
    <Screen>
      <ScreenHeader title="Đăng trang" />
      {published ? (
        <PublishResult {...published} isNew onAgain={() => setPublished(null)} />
      ) : (
        <PublishForm slug={null} initialBase={null} page={null} onDone={setPublished} />
      )}
    </Screen>
  )
}

function NewVersion({ slug }: { slug: string }) {
  const navigate = useNavigate()
  const [published, setPublished] = useState<Published>(null)
  const meta = useQuery(pageMetaQuery(slug))
  const page = useQuery(pagesQuery).data?.pages.find((entry) => entry.slug === slug) ?? null
  const code = meta.isError ? errorCode(meta.error) : null

  return (
    <Screen>
      <ScreenHeader title="Đăng phiên bản mới">
        <p className="mt-1 text-muted-foreground text-sm [overflow-wrap:anywhere]">
          {[meta.data?.meta.title ?? page?.title, slug].filter(Boolean).join(' · ')}
        </p>
      </ScreenHeader>
      {published ? (
        <PublishResult {...published} isNew={false} onAgain={() => void navigate({ to: '/publish', search: {} })} />
      ) : meta.data ? (
        <PublishForm slug={slug} initialBase={meta.data} page={page} onDone={setPublished} />
      ) : code ? (
        <div className="mt-4">
          <ErrorAlert message={errorMessage(code)} />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="min-h-11 px-4"
              disabled={meta.isFetching}
              onClick={() => void meta.refetch()}
            >
              Thử lại
            </Button>
            {code === 'page_not_found' && (
              <Link to="/publish" search={{}} className={cn(buttonVariants({ variant: 'ghost' }), 'min-h-11 px-4')}>
                Đăng thành trang mới
              </Link>
            )}
          </div>
        </div>
      ) : (
        <div aria-busy="true" className="mt-6 h-40 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải thông tin trang…</span>
        </div>
      )}
    </Screen>
  )
}
