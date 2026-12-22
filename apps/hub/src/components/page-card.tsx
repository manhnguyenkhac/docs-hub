import {
  type CatalogPage,
  type CatalogVisibility,
  DEPLOY_LABELS,
  STATUS_LABELS,
  TYPE_LABELS,
  VISIBILITY_LABELS,
} from '@docs-hub/shared'
import { Link } from '@tanstack/react-router'
import { Ban, CircleAlert, Globe, KeyRound, Link2, Lock, type LucideIcon, Settings2, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { formatDate, label } from '@/lib/catalog-labels'

const VISIBILITY_ICONS: Record<CatalogVisibility, LucideIcon> = {
  private: Lock,
  password: KeyRound,
  link: Link2,
  public: Globe,
  gone: Ban,
}

function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'warning' | 'danger' }) {
  // Text keeps the foreground colour for AA contrast; the tone only colours the border, background and icon.
  const tones = {
    muted: 'border-border bg-muted/60',
    warning: 'border-amber-500/60 bg-amber-500/10 [&_svg]:text-amber-600 dark:[&_svg]:text-amber-400',
    danger: 'border-destructive/50 bg-destructive/10 [&_svg]:text-destructive',
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-foreground text-xs [&_svg]:size-3.5 [&_svg]:shrink-0 ${tones[tone]}`}
    >
      {children}
    </span>
  )
}

/**
 * One catalog entry. The whole card opens the page through the hub (`/go/<slug>`, T3.3), built from the slug only; the
 * button in the corner opens the hub's own screen about the page.
 * Every field from page.json is rendered as text.
 */
export function PageCard({ page, stale }: { page: CatalogPage; stale: boolean }) {
  const VisibilityIcon = VISIBILITY_ICONS[page.visibility] ?? Lock
  const meta = [label(TYPE_LABELS, page.type), page.project, page.customer].filter(Boolean).join(' · ')

  return (
    <article className="relative min-w-0 rounded-2xl border border-border bg-card p-4 text-card-foreground transition-colors [overflow-wrap:anywhere] hover:bg-muted/40 has-[h3_a:focus-visible]:outline-2 has-[h3_a:focus-visible]:outline-foreground has-[h3_a:focus-visible]:outline-offset-2">
      <h3 className="pr-10 font-semibold text-base leading-snug">
        <a
          href={`/go/${encodeURIComponent(page.slug)}`}
          className="outline-none after:absolute after:inset-0 after:rounded-2xl after:content-['']"
        >
          {page.title}
        </a>
      </h3>
      {/* After the title link in the DOM and above its overlay. */}
      <Link
        to="/pages/$slug"
        params={{ slug: page.slug }}
        aria-label={`Quản lý ${page.title}`}
        className="absolute top-1.5 right-1.5 inline-flex size-11 items-center justify-center rounded-xl text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
      >
        <Settings2 aria-hidden="true" className="size-5" />
      </Link>
      <p className="mt-1 text-muted-foreground text-sm">{meta}</p>
      {page.summary && <p className="mt-2 line-clamp-2 text-sm">{page.summary}</p>}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Badge>
          <VisibilityIcon aria-hidden="true" />
          <span className="sr-only">Truy cập: </span>
          {label(VISIBILITY_LABELS, page.visibility)}
        </Badge>
        {page.status !== 'active' && <Badge>{label(STATUS_LABELS, page.status)}</Badge>}
        {page.deployStatus === 'pending' && <Badge>{label(DEPLOY_LABELS, page.deployStatus)}</Badge>}
        {page.deployStatus === 'failed' && (
          <Badge tone="danger">
            <CircleAlert aria-hidden="true" />
            {label(DEPLOY_LABELS, page.deployStatus)}
          </Badge>
        )}
        {stale && page.verifiedAt && (
          <Badge tone="warning">
            <TriangleAlert aria-hidden="true" />
            Cần kiểm lại (xác minh {formatDate(page.verifiedAt)})
          </Badge>
        )}
      </div>
      {page.tags.length > 0 && (
        <p className="mt-2 text-muted-foreground text-xs">{page.tags.map((tag) => `#${tag}`).join(' ')}</p>
      )}
    </article>
  )
}
