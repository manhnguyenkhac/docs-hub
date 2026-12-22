import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'
import { textDiffQuery } from '@/lib/api-versions'
import { loadErrorMessage } from '@/lib/versions/errors'
import { displayPath, type FileChange } from '@/lib/versions/files'
import { formatNumber } from '@/lib/versions/labels'
import type { SourceKind } from '@/lib/versions/source-lines'
import { useSessionEnd } from '@/lib/versions/use-session-end'
import './text-diff.css'

/** Differing lines shown at first, and at most after "Hiện thêm": more would make a phone slow. */
const FIRST_ROWS = 600
const MAX_ROWS = 5_000

const FAILURES = {
  'not-text': 'File không phải văn bản UTF-8 nên không so sánh được từng dòng.',
  'too-different': 'Hai bản khác nhau quá nhiều để so sánh từng dòng trên thiết bị này.',
  timeout: 'So sánh lâu quá nên hub đã dừng, có thể vì thiết bị đang bận. Vui lòng thử lại.',
  failed: 'Không so sánh được file này. Vui lòng thử lại.',
}

/** What changed in a text file, line by line. */
export function TextDiff({ change, kind }: { change: FileChange; kind: SourceKind }) {
  const [maxRows, setMaxRows] = useState(FIRST_ROWS)
  const diff = useQuery({
    ...textDiffQuery({ oldSha: change.before?.sha ?? null, newSha: change.after?.sha ?? null, kind, maxRows }),
    placeholderData: keepPreviousData,
  })
  useSessionEnd(diff.error)

  const result = diff.data
  if (!result && !diff.isError) {
    return (
      <div aria-busy="true" className="border-border border-t p-4">
        <p role="status" className="text-muted-foreground text-sm">
          Đang so sánh…
        </p>
        <div className="mt-3 h-24 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
      </div>
    )
  }
  if (result?.status !== 'done') {
    return (
      <div className="border-border border-t p-4">
        <ErrorAlert message={result ? FAILURES[result.status] : loadErrorMessage(diff.error, 'nội dung file')} />
        {(!result || result.status === 'failed' || result.status === 'timeout') && (
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={diff.isFetching}
            onClick={() => void diff.refetch()}
          >
            Thử lại
          </Button>
        )}
      </div>
    )
  }

  const { html, added, removed, shown, hidden, formatted } = result
  const total = added + removed
  return (
    <div className="min-w-0 border-border border-t">
      <div className="flex flex-col gap-1 p-4 text-muted-foreground text-sm">
        {total > 0 && (
          <p>
            Thêm {formatNumber(added)} dòng, bớt {formatNumber(removed)} dòng.
          </p>
        )}
        {total > 0 && formatted && <p>Dòng dài đã được ngắt ra cho dễ đọc, số dòng là của phần hiện ở đây.</p>}
        {total === 0 && hidden === 0 && <p>File không có nội dung.</p>}
        {hidden > 0 && (
          <p>
            {total === 0 ? 'Chữ trong hai bản giống nhau. ' : ''}
            {formatNumber(hidden)} dòng chỉ khác ký tự xuống dòng (CRLF/LF) hoặc chỗ ngắt dòng
            {total === 0 ? '.' : ', không hiện ở dưới.'}
          </p>
        )}
      </div>
      {html && <DiffHtml html={html} label={`Khác biệt của ${displayPath(change.path)}`} />}
      {shown < total && (
        <div className="p-4">
          <p className="text-muted-foreground text-sm">
            Mới hiện {formatNumber(shown)} trong {formatNumber(total)} dòng khác nhau.
            {maxRows === MAX_ROWS && ' Phần còn lại quá dài để hiện trên trình duyệt.'}
          </p>
          {maxRows < MAX_ROWS && (
            <Button
              variant="outline"
              className="mt-3 min-h-11 px-4"
              disabled={diff.isFetching}
              onClick={() => setMaxRows(MAX_ROWS)}
            >
              {diff.isFetching ? 'Đang tải…' : 'Hiện thêm'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The only place that puts HTML of a comparison on the screen. It comes from renderDiff, where diff2html escapes every
 * line of the page; nothing else (file names, messages, commit texts) goes through it.
 */
function DiffHtml({ html, label }: { html: string; label: string }) {
  return (
    // biome-ignore lint/security/noDangerouslySetInnerHtml: markup of diff2html around escaped text, see renderDiff
    <section aria-label={label} className="text-diff" dangerouslySetInnerHTML={{ __html: html }} />
  )
}
