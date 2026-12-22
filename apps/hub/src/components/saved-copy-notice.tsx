import { formatDateTime } from '@docs-hub/shared'
import { cn } from 'cn'
import { CloudOff } from 'lucide-react'

/**
 * Says that what is shown comes from the catalog saved on this device, without a network; the live region stays so
 * that the notice is announced when it appears.
 */
export function SavedCopyNotice({ savedAt, className }: { savedAt: number | undefined; className?: string }) {
  const [date, time] = savedAt === undefined ? [] : formatDateTime(savedAt).split(' ')
  return (
    <div role="status">
      {savedAt !== undefined && (
        <p className={cn('flex gap-2 rounded-lg bg-muted p-3 text-sm', className)}>
          <CloudOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Đang xem bản đã lưu lúc {time} {date}.
        </p>
      )}
    </div>
  )
}
