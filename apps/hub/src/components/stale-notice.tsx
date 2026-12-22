import { CloudOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CHECK_AGAIN } from '@/lib/api-access'

/**
 * Marks what a section shows as not checked: reading it again from the hub failed (no network, or the hub failed), so
 * it may be old. An installed app has no reload button, so the notice brings its own.
 */
export function StaleNotice({
  show,
  what,
  checking,
  onCheck,
  className,
}: {
  show: boolean
  /** What may be old, as the subject of a sentence ("Mức truy cập và link dưới đây"). */
  what: string
  checking: boolean
  onCheck: () => void
  className?: string
}) {
  return (
    <div role="status" className={show ? className : undefined}>
      {show && (
        <div className="rounded-lg border border-border bg-muted/60 p-3 text-sm">
          <p className="flex gap-2">
            <CloudOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>Chưa kiểm tra lại được với hub: {what} có thể đã cũ.</span>
          </p>
          <Button
            variant="outline"
            className="mt-2 min-h-11 px-4"
            disabled={checking}
            focusableWhenDisabled
            onClick={onCheck}
          >
            {checking ? 'Đang kiểm tra…' : CHECK_AGAIN}
          </Button>
        </div>
      )}
    </div>
  )
}
