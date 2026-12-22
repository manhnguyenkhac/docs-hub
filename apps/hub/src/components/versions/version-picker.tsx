import { formatDateTime, type PageVersion, versionText } from '@docs-hub/shared'
import { useId, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import type { CompareSearch } from '@/lib/versions/compare-search'
import { shortSha, versionOptions, versionOrigin } from '@/lib/versions/labels'

/** Picks the two versions with the phone's own list picker. */
export function VersionPicker({
  slug,
  versions,
  from,
  to,
  hasMore,
  loadingMore,
  onLoadMore,
  onChange,
}: {
  slug: string
  versions: PageVersion[]
  from: string | undefined
  to: string | undefined
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onChange: (patch: CompareSearch) => void
}) {
  const position = (commit: string | undefined) => versions.findIndex((version) => version.commit === commit)
  // The list is newest first, so the older version has the larger position.
  const options = useMemo(() => versionOptions(slug, versions), [slug, versions])
  const reversed = position(to) !== -1 && position(from) !== -1 && position(from) < position(to)
  return (
    <div className="mt-4 flex flex-col gap-3">
      <VersionSelect
        label="Bản cũ"
        slug={slug}
        options={options}
        chosen={versions[position(from)]}
        value={from}
        onChange={(commit) => onChange({ from: commit })}
      />
      <VersionSelect
        label="Bản mới"
        slug={slug}
        options={options}
        chosen={versions[position(to)]}
        value={to}
        onChange={(commit) => onChange({ to: commit })}
      />
      {reversed && (
        <div>
          <p className="text-muted-foreground text-sm">
            “Bản cũ” đang mới hơn “Bản mới”, nên dòng thêm và dòng bớt bị đảo ngược.
          </p>
          <Button variant="outline" className="mt-2 min-h-11 px-4" onClick={() => onChange({ from: to, to: from })}>
            Đổi chỗ hai bản
          </Button>
        </div>
      )}
      {hasMore && (
        <Button variant="ghost" className="min-h-11 self-start px-4" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? 'Đang tải…' : 'Tải thêm phiên bản cũ để chọn'}
        </Button>
      )}
    </div>
  )
}

function VersionSelect({
  label,
  slug,
  options,
  chosen,
  value,
  onChange,
}: {
  label: string
  slug: string
  /** Text of each version, by commit. */
  options: Map<string, string>
  /** The chosen version, when it is loaded. */
  chosen: PageVersion | undefined
  value: string | undefined
  onChange: (commit: string) => void
}) {
  const id = useId()
  const detailId = `${id}-detail`
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      <select
        id={id}
        value={value ?? ''}
        aria-describedby={chosen ? detailId : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="h-12 w-full min-w-0 truncate rounded-xl border border-border bg-input/30 px-3 text-sm outline-none focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2"
      >
        {value === undefined && (
          <option value="" disabled>
            Chọn phiên bản
          </option>
        )}
        {value !== undefined && !chosen && <option value={value}>Phiên bản {shortSha(value)}</option>}
        {[...options].map(([commit, text]) => (
          <option key={commit} value={commit}>
            {text}
          </option>
        ))}
      </select>
      {/* A phone cuts the text of a select off after the time. */}
      {chosen && (
        <p id={detailId} className="text-sm leading-snug [overflow-wrap:anywhere]">
          <span className="block font-medium">{versionText(slug, chosen).title || 'Không có mô tả'}</span>
          <span className="text-muted-foreground">
            {`${formatDateTime(chosen.createdAt)} · ${versionOrigin(slug, chosen)} · `}
            <span className="font-mono text-xs">{shortSha(chosen.commit)}</span>
          </span>
        </p>
      )}
    </div>
  )
}
