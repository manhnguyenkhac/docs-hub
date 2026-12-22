import type { PublishProgress } from '@docs-hub/shared'
import { type Ref, useId } from 'react'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/site-files'

/** Coarse steps, so a screen reader is not flooded with numbers. */
function stepText({ phase, waiting }: PublishProgress): string {
  if (waiting !== undefined) return `GitHub hoặc mạng đang bận, tự thử lại sau ${Math.ceil(waiting)} giây.`
  return phase === 'commit' ? 'Đang tạo phiên bản trên GitHub…' : 'Đang gửi file…'
}

export function ProgressPanel({
  progress,
  onCancel,
  ref,
}: {
  progress: PublishProgress
  onCancel: () => void
  ref: Ref<HTMLDivElement>
}) {
  const titleId = useId()
  const { filesDone, filesTotal, bytesDone, bytesTotal, phase, waiting } = progress
  const percent = phase === 'commit' ? 100 : Math.round(((bytesTotal ? bytesDone / bytesTotal : 0) || 0) * 100)
  const numbers = `${filesDone}/${filesTotal} file · ${formatBytes(bytesDone)} / ${formatBytes(bytesTotal)}`
  return (
    <div ref={ref} tabIndex={-1} className="min-w-0 rounded-2xl border border-border bg-card p-4 outline-none">
      <p id={titleId} className="font-medium">
        Đang đăng trang
      </p>
      <div
        role="progressbar"
        aria-labelledby={titleId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={numbers}
        className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="mt-2 text-muted-foreground text-sm">{numbers}</p>
      <p role="status" className="mt-1 text-sm">
        {stepText(progress)}
      </p>
      <p className="mt-1 text-muted-foreground text-sm">Giữ màn hình này mở cho tới khi xong.</p>
      {/* A commit on its way cannot be taken back, so there is nothing to cancel then. */}
      <Button
        variant="outline"
        className="mt-3 min-h-11 px-4"
        disabled={phase === 'commit' && waiting === undefined}
        onClick={onCancel}
      >
        Huỷ
      </Button>
    </div>
  )
}
