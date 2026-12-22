import { formatDateTime, type PageVersion, versionDeployLabel, versionText } from '@docs-hub/shared'
import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { CircleAlert, CircleCheck, GitCompareArrows, LoaderCircle, RotateCcw } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import { shortSha, versionName, versionOrigin } from '@/lib/versions/labels'

function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'success' | 'danger' }) {
  // As on the catalog cards: the text keeps the foreground colour for contrast.
  const tones = {
    muted: 'border-border bg-muted/60',
    success: 'border-emerald-600/50 bg-emerald-500/10 [&_svg]:text-emerald-700 dark:[&_svg]:text-emerald-400',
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

/** One version of a page: what it is, whether visitors get it, and what can be done with it. */
export function VersionItem({
  slug,
  version,
  running,
  previous,
  hasPrevious,
  restoring,
  onRestore,
}: {
  slug: string
  version: PageVersion
  running: boolean
  /** The version before this one, when it is loaded. */
  previous: PageVersion | undefined
  hasPrevious: boolean
  /** A restore runs, also after its dialog was closed: `this` when it is this version's. One at a time. */
  restoring: 'this' | 'other' | null
  onRestore: () => void
}) {
  const status = version.deployStatus
  const name = `${versionName(slug, version)}, ${formatDateTime(version.createdAt)}`
  return (
    <li className="min-w-0 p-4">
      <p className="font-medium text-sm leading-snug [overflow-wrap:anywhere]">
        {versionText(slug, version).title || 'Không có mô tả'}
      </p>
      <p className="mt-1 text-muted-foreground text-sm">
        <time dateTime={version.createdAt}>{formatDateTime(version.createdAt)}</time>
        {` · ${versionOrigin(slug, version)} · `}
        <span className="font-mono text-xs">{shortSha(version.commit)}</span>
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
        {version.current && <Badge>Mới nhất</Badge>}
        {status && (
          <Badge tone={running ? 'success' : status === 'failed' ? 'danger' : 'muted'}>
            {running && <CircleCheck aria-hidden="true" />}
            {status === 'pending' && (
              <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
            )}
            {status === 'failed' && <CircleAlert aria-hidden="true" />}
            {versionDeployLabel(status, running)}
          </Badge>
        )}
        {status === null && version.current && <Badge>Chưa rõ đã lên mạng chưa</Badge>}
      </div>
      {(hasPrevious || !version.current) && (
        <div className="mt-2 -mb-1 flex flex-wrap gap-2">
          {hasPrevious && (
            <Link
              to="/pages/$slug/compare"
              params={{ slug }}
              search={{ from: previous?.commit, to: version.commit }}
              aria-label={`So sánh với bản trước: ${name}`}
              className={cn(buttonVariants({ variant: 'outline' }), 'min-h-11 px-4')}
            >
              <GitCompareArrows aria-hidden="true" />
              So sánh
            </Link>
          )}
          {!version.current && (
            <Button
              variant="outline"
              className="min-h-11 px-4"
              aria-haspopup="dialog"
              aria-label={`${restoring === 'this' ? 'Đang khôi phục' : 'Khôi phục'}: ${name}`}
              disabled={restoring !== null}
              // The focus comes back here when the dialog is closed while the restore runs.
              focusableWhenDisabled
              onClick={onRestore}
            >
              <RotateCcw aria-hidden="true" />
              {restoring === 'this' ? 'Đang khôi phục…' : 'Khôi phục'}
            </Button>
          )}
        </div>
      )}
    </li>
  )
}
