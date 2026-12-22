import { useQuery } from '@tanstack/react-query'
import { ChevronDown, FileMinus, FilePen, FilePlus, type LucideIcon } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'
import { versionFilesQuery } from '@/lib/api-versions'
import { loadErrorMessage } from '@/lib/versions/errors'
import {
  compareTrees,
  displayPath,
  type FileChange,
  fileView,
  isTooLarge,
  MAX_COMPARE_BYTES,
} from '@/lib/versions/files'
import { formatBytes } from '@/lib/versions/labels'
import { useSessionEnd } from '@/lib/versions/use-session-end'
import { ImageCompare } from './image-compare'
import { TextDiff } from './text-diff'

const STATUS: Record<FileChange['status'], { label: string; icon: LucideIcon; tone: string }> = {
  changed: { label: 'Đã sửa', icon: FilePen, tone: 'text-amber-700 dark:text-amber-400' },
  added: { label: 'Thêm mới', icon: FilePlus, tone: 'text-emerald-700 dark:text-emerald-400' },
  removed: { label: 'Đã xoá', icon: FileMinus, tone: 'text-destructive' },
  renamed: { label: 'Đổi tên', icon: FilePen, tone: 'text-muted-foreground' },
}

/** The files that differ between two versions; each one opens to show what changed. */
export function ComparedFiles({ slug, from, to }: { slug: string; from: string; to: string }) {
  const before = useQuery(versionFilesQuery(slug, from))
  const after = useQuery(versionFilesQuery(slug, to))
  const error = before.error ?? after.error
  useSessionEnd(error)
  const changes = useMemo(
    () => (before.data && after.data ? compareTrees(before.data, after.data) : null),
    [before.data, after.data],
  )

  return (
    <section aria-labelledby="files-heading" className="mt-6 min-w-0">
      <h2 id="files-heading" className="font-semibold text-lg">
        File khác nhau{changes ? ` (${changes.length})` : ''}
      </h2>
      {error ? (
        <>
          <ErrorAlert message={loadErrorMessage(error, 'danh sách file của hai phiên bản')} className="mt-3" />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={before.isFetching || after.isFetching}
            onClick={() => {
              if (before.isError) void before.refetch()
              if (after.isError) void after.refetch()
            }}
          >
            Thử lại
          </Button>
        </>
      ) : !changes ? (
        <div aria-busy="true" className="mt-3 h-24 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải danh sách file…</span>
        </div>
      ) : (
        <>
          {(before.data?.truncated || after.data?.truncated) && (
            <ErrorAlert
              message="GitHub chỉ trả về một phần danh sách file vì trang có quá nhiều file, nên kết quả này có thể thiếu."
              className="mt-3"
            />
          )}
          {changes.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-border border-dashed p-6 text-center text-muted-foreground text-sm">
              {from === to ? 'Hai bản đang chọn là một.' : 'Hai phiên bản có nội dung giống hệt nhau.'}
            </p>
          ) : (
            <ul className="mt-3 flex min-w-0 flex-col gap-3">
              {changes.map((change) => (
                <li key={change.path} className="min-w-0 rounded-2xl border border-border bg-card text-card-foreground">
                  {/* Most pages are one file: then there is nothing to choose. */}
                  <FileItem change={change} openAtFirst={changes.length === 1} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

function sizeText({ before, after }: FileChange): string {
  if (before && after) {
    return before.size === after.size
      ? formatBytes(after.size)
      : `${formatBytes(before.size)} → ${formatBytes(after.size)}`
  }
  return formatBytes((after ?? before)?.size ?? 0)
}

function FileItem({ change, openAtFirst }: { change: FileChange; openAtFirst: boolean }) {
  const [open, setOpen] = useState(openAtFirst)
  const panelId = useId()
  const { label, icon: Icon, tone } = STATUS[change.status]
  const view = fileView(change.path)
  // Why a file cannot be opened, if so.
  const note =
    change.status === 'renamed'
      ? `Tên cũ: ${displayPath(change.oldPath ?? '')}. Nội dung giữ nguyên.`
      : view.type === 'binary'
        ? 'File nhị phân: chỉ so sánh được dung lượng.'
        : isTooLarge(change)
          ? `File lớn hơn ${formatBytes(MAX_COMPARE_BYTES)} nên không mở để so sánh trên trình duyệt.`
          : null

  const summary = (
    <>
      <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${tone}`} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-sm [overflow-wrap:anywhere]">{displayPath(change.path)}</span>
        <span className="block text-muted-foreground text-xs">
          {label} · {sizeText(change)}
        </span>
      </span>
    </>
  )
  if (note) {
    return (
      <div className="p-4">
        <h3 className="flex gap-2 font-normal">{summary}</h3>
        <p className="mt-2 text-muted-foreground text-sm [overflow-wrap:anywhere]">{note}</p>
      </div>
    )
  }
  return (
    <>
      <h3 className="font-normal">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          className="flex min-h-14 w-full gap-2 rounded-2xl p-4 text-left outline-none hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-foreground"
        >
          {summary}
          <ChevronDown
            aria-hidden="true"
            className={`mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </h3>
      <div id={panelId} className="min-w-0">
        {open &&
          (view.type === 'image' ? (
            <ImageCompare change={change} mime={view.mime} />
          ) : view.type === 'text' ? (
            <TextDiff change={change} kind={view.kind} />
          ) : null)}
      </div>
    </>
  )
}
