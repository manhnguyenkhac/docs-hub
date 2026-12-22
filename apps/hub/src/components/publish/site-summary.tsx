import {
  type CatalogVisibility,
  type ScanFinding,
  type SiteProblem,
  scanFindingMessage,
  siteProblemMessage,
} from '@docs-hub/shared'
import { CircleAlert, FileCheck, X } from 'lucide-react'
import { type Ref, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type ChosenFile, type FileRow, type FittedSite, fileRows, formatBytes } from '@/lib/site-files'
import { CheckField } from './field'
import { Notice } from './notice'

const MAX_LISTED = 8
/** How many more files each "Hiện thêm" adds: a folder can hold thousands. */
const MORE_LISTED = 100

/** The first names of a list and how many more there are. */
function names(paths: readonly string[], max = 3): string {
  const shown = paths.slice(0, max).map((path) => `"${path}"`)
  return paths.length > max ? `${shown.join(', ')} và ${paths.length - max} file khác` : shown.join(', ')
}

function changeText({ kind, from, to }: NonNullable<FittedSite<ChosenFile>['change']>): string {
  return kind === 'renamed'
    ? `File "${from}" được lưu thành "${to}" để trang mở đúng địa chỉ.`
    : `Không có "${from}", nên trang sẽ mở "${to}" đầu tiên.`
}

/** What is about to be published, in the owner's words, and everything the hub changed or left out. */
export function SiteSummary({
  site,
  entry,
  skipped,
  trimmed,
  removed,
  problems,
  onRename,
  onDrop,
  disabled,
}: {
  site: FittedSite<ChosenFile>
  entry: string
  skipped: readonly string[]
  /** Text around a pasted code block was left out. */
  trimmed: boolean
  /** Files of the current version that this one no longer has. */
  removed: readonly string[]
  /** What keeps the files from being published; the files it names are listed first. */
  problems: readonly SiteProblem[]
  /** Offered when the entry follows the only HTML file of a set. */
  onRename: (() => void) | null
  /** Leaves one file out, by its place in `site.files`; null when the files were not picked one by one. */
  onDrop: ((index: number) => void) | null
  disabled: boolean
}) {
  const rows = fileRows(site.files, problems)
  const summary = useRef<HTMLDivElement>(null)
  /** The row that was just left out: the button that had the focus is gone. */
  const dropped = useRef<{ rejected: boolean; place: number } | null>(null)
  useEffect(() => {
    if (!dropped.current) return
    const { rejected, place } = dropped.current
    dropped.current = null
    // The next file of the same kind, else the one before it. After the last bad file there is nothing more to leave out.
    const buttons = summary.current?.querySelectorAll<HTMLElement>(`button[data-rejected="${rejected}"]`) ?? []
    const next = buttons[Math.min(place, buttons.length - 1)] ?? summary.current
    next?.focus()
  })
  const drop = ({ index, rejected }: FileRow<ChosenFile>) => {
    dropped.current = { rejected, place: rows.filter((row) => row.rejected === rejected && row.index < index).length }
    onDrop?.(index)
  }
  const bytes = site.files.reduce((sum, file) => sum + file.blob.size, 0)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        ref={summary}
        tabIndex={-1}
        className="min-w-0 rounded-2xl border border-border bg-card p-4 outline-none focus-visible:outline-2 focus-visible:outline-foreground"
      >
        <p className="flex items-center gap-2 font-medium">
          <FileCheck aria-hidden="true" className="size-4 shrink-0" />
          {site.files.length} file · {formatBytes(bytes)}
        </p>
        <p className="mt-1 text-muted-foreground text-sm [overflow-wrap:anywhere]">Mở đầu tiên: {entry}</p>
        {(rows.length > 1 || rows[0]?.rejected) && <FileList rows={rows} onDrop={onDrop && drop} disabled={disabled} />}
      </div>
      {site.change && (
        <Notice>
          {changeText(site.change)}
          {onRename && (
            <Button variant="outline" className="mt-2 flex min-h-11 px-4" onClick={onRename}>
              Đổi tên thành {site.change.from}
            </Button>
          )}
        </Notice>
      )}
      {trimmed && <Notice>Chỉ lấy khối mã HTML; phần chữ của câu trả lời AI ở ngoài khối mã đã được bỏ.</Notice>}
      {skipped.length > 0 && (
        <Notice>
          Đã bỏ qua {skipped.length} file hệ thống không thuộc trang: {names(skipped)}.
        </Notice>
      )}
      {/* The list of the current version can arrive after the files were chosen. */}
      <div aria-live="polite" className="empty:sr-only">
        {removed.length > 0 && (
          <Notice tone="warning">
            Phiên bản mới thay toàn bộ file của trang. {removed.length} file của phiên bản đang dùng sẽ không còn:{' '}
            {names(removed)}. Nếu vẫn cần, hãy chọn chúng cùng lúc.
          </Notice>
        )}
      </div>
    </div>
  )
}

/** The chosen files, each with a way to leave it out, so that one bad file does not mean choosing all of them again. */
function FileList({
  rows,
  onDrop,
  disabled,
}: {
  rows: FileRow<ChosenFile>[]
  onDrop: ((row: FileRow<ChosenFile>) => void) | null
  disabled: boolean
}) {
  const [limit, setLimit] = useState(MAX_LISTED)
  return (
    <>
      <ul aria-label="Các file đã chọn" className="mt-2 divide-y divide-border text-sm">
        {rows.slice(0, limit).map((row) => (
          <li key={`${row.index}:${row.file.path}`} className="flex min-w-0 items-center gap-2 py-0.5">
            {row.rejected && <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />}
            <span className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
              {row.rejected && <span className="sr-only">Không đăng được: </span>}
              {row.file.path} <span className="text-muted-foreground">({formatBytes(row.file.blob.size)})</span>
            </span>
            {onDrop && (
              <Button
                variant="ghost"
                className="min-h-11 shrink-0 px-3"
                data-rejected={row.rejected}
                disabled={disabled}
                aria-label={`Bỏ ${row.file.path}`}
                onClick={() => onDrop(row)}
              >
                <X aria-hidden="true" />
                Bỏ
              </Button>
            )}
          </li>
        ))}
      </ul>
      {rows.length > limit && (
        <Button variant="ghost" className="mt-1 min-h-11 px-3" onClick={() => setLimit(limit + MORE_LISTED)}>
          Hiện thêm, còn {rows.length - limit} file
        </Button>
      )}
    </>
  )
}

/** Asked when the files of the current version cannot be listed, so the hub cannot say which ones will be gone. */
export function UnknownFiles({
  truncated,
  loading,
  onRetry,
  accepted,
  onAccept,
  disabled,
  missing,
}: {
  /** GitHub has the list but gives only a part of it; trying again does not help. */
  truncated: boolean
  loading: boolean
  onRetry: () => void
  accepted: boolean
  onAccept: (accepted: boolean) => void
  disabled: boolean
  /** The owner tried to publish without agreeing. */
  missing: boolean
}) {
  return (
    <Notice tone="warning">
      <p className="font-medium">Chưa biết những file nào của trang sẽ mất.</p>
      <p className="mt-1">
        {truncated
          ? 'Trang có quá nhiều file nên GitHub chỉ cho xem một phần danh sách.'
          : 'Hub không đọc được danh sách file của phiên bản đang dùng.'}{' '}
        Phiên bản mới thay toàn bộ file của trang: file nào không nằm trong các file đã chọn ở trên sẽ không còn.
      </p>
      {!truncated && (
        <Button variant="outline" className="mt-2 flex min-h-11 px-4" disabled={loading || disabled} onClick={onRetry}>
          {loading ? 'Đang đọc lại…' : 'Đọc lại danh sách'}
        </Button>
      )}
      <div className="mt-2">
        <CheckField
          label="Tôi hiểu, vẫn đăng và bỏ các file cũ không được chọn"
          checked={accepted}
          disabled={disabled}
          error={missing ? 'Đánh dấu ô này nếu vẫn muốn đăng.' : undefined}
          onChange={onAccept}
        />
      </div>
    </Notice>
  )
}

/** The reasons the files cannot be published. It takes the focus when the owner tries anyway. */
export function SiteProblems({ problems, ref }: { problems: readonly SiteProblem[]; ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} role="alert" tabIndex={-1} className="rounded-lg outline-none empty:sr-only">
      {problems.length > 0 && (
        <div className="flex min-w-0 gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            {problems[0]?.code === 'no_files' ? (
              <p>{siteProblemMessage(problems[0])} Hãy chọn file hoặc dán HTML.</p>
            ) : (
              <>
                <p className="font-medium">Chưa đăng được các file này:</p>
                <ul className="mt-1 list-disc pl-4">
                  {problems.slice(0, MAX_LISTED).map((problem) => (
                    <li key={`${problem.code}:${problem.path ?? ''}`}>{siteProblemMessage(problem)}</li>
                  ))}
                  {problems.length > MAX_LISTED && <li>… và {problems.length - MAX_LISTED} lỗi khác</li>}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** A warning only: the owner may well want the address of a server in a private runbook. */
export function ContentWarnings({
  findings,
  visibility,
}: {
  findings: readonly ScanFinding[]
  visibility: CatalogVisibility | null
}) {
  return (
    <div aria-live="polite" className="empty:sr-only">
      {findings.length > 0 && (
        <Notice tone="warning">
          <p className="font-medium">Nội dung có thể chứa thông tin nhạy cảm:</p>
          <ul className="mt-1 list-disc pl-4">
            {findings.slice(0, MAX_LISTED).map((finding) => (
              <li key={`${finding.kind}:${finding.path}`}>{scanFindingMessage(finding)}</li>
            ))}
            {findings.length > MAX_LISTED && <li>… và {findings.length - MAX_LISTED} chỗ khác</li>}
          </ul>
          <p className="mt-1">
            {visibility === 'public'
              ? 'Trang này đang Công khai: ai mở địa chỉ cũng đọc được những nội dung này.'
              : 'Vẫn đăng được. Hãy xoá những chỗ này trước khi chia sẻ hoặc để trang công khai.'}
          </p>
        </Notice>
      )}
    </div>
  )
}
