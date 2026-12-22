import { Check, Copy, Share2, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

type CopyState = 'idle' | 'copied' | 'failed'

/**
 * A password, share URL or API token the server answers only once. It stays on screen until the owner says it is
 * saved, and takes the focus when it appears so nobody misses it.
 */
export function SecretOnce({
  title,
  secret,
  warning,
  shareable = false,
  onDone,
}: {
  title: string
  secret: string
  warning: string
  /** Offers the system share sheet where the browser has one; `secret` must be a URL. */
  shareable?: boolean
  onDone: () => void
}) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [copy, setCopy] = useState<CopyState>('idle')
  const canShare = shareable && typeof navigator.share === 'function'

  useEffect(() => ref.current?.focus(), [])

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(secret)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; this group only shows a value.
    <div
      ref={ref}
      role="group"
      tabIndex={-1}
      aria-labelledby={id}
      className="rounded-2xl border border-foreground/40 bg-card p-4 outline-none focus-visible:outline-2 focus-visible:outline-foreground"
    >
      <h3 id={id} className="font-semibold text-base">
        {title}
      </h3>
      <code className="mt-2 block select-all rounded-lg bg-muted p-3 font-mono text-sm [overflow-wrap:anywhere]">
        {secret}
      </code>
      <p className="mt-2 flex gap-2 text-sm">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>{warning}</span>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button className="min-h-11 px-4" onClick={() => void copySecret()}>
          {copy === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          Sao chép
        </Button>
        {canShare && (
          <Button
            variant="outline"
            className="min-h-11 px-4"
            // Rejects when the owner closes the share sheet: nothing to report.
            onClick={() => void navigator.share({ url: secret }).catch(() => {})}
          >
            <Share2 aria-hidden="true" />
            Chia sẻ
          </Button>
        )}
        <Button variant="ghost" className="min-h-11 px-4" onClick={onDone}>
          Đã lưu, ẩn đi
        </Button>
      </div>
      <p role="status" className="mt-1 min-h-5 text-muted-foreground text-sm">
        {copy === 'copied' && 'Đã sao chép.'}
        {copy === 'failed' && 'Không sao chép được. Nhấn giữ vào nội dung ở trên để chọn và sao chép.'}
      </p>
    </div>
  )
}
