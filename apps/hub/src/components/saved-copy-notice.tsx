import { formatDateTime } from '@docs-hub/shared'
import { cn } from 'cn'
import { CloudOff } from 'lucide-react'
import { Button } from '@/components/ui/button'

/**
 * Says that what is shown comes from the catalog saved on this device because the hub could not be reached, and what
 * that means; the live region stays so that the notice is announced when it appears.
 */
export function SavedCopyNotice({
  savedAt,
  onRetry,
  retrying,
  className,
}: {
  savedAt: number | undefined
  onRetry: () => void
  retrying: boolean
  className?: string
}) {
  const [date, time] = savedAt === undefined ? [] : formatDateTime(savedAt).split(' ')
  return (
    <div role="status">
      {savedAt !== undefined && (
        <div className={cn('rounded-lg bg-muted p-3 text-sm', className)}>
          <p className="flex gap-2">
            <CloudOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              Không kết nối được hub. Đang xem bản đã lưu lúc {time} {date}; mở trang cần có mạng.
            </span>
          </p>
          <Button
            variant="outline"
            className="mt-2 min-h-11 px-4"
            disabled={retrying}
            focusableWhenDisabled
            onClick={onRetry}
          >
            {retrying ? 'Đang thử lại…' : 'Thử lại'}
          </Button>
        </div>
      )}
    </div>
  )
}
