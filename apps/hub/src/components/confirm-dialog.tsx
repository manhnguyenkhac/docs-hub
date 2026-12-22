import { type ReactNode, useEffect, useId, useRef } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'

/**
 * Asks before an action that opens a page to others or cannot be undone. A native modal dialog: the browser traps the
 * focus, closes it on Escape or the back gesture and gives the focus back. The cancel button comes first, so it has
 * the focus when the dialog opens.
 *
 * Closing it never stops a running action (the request is on its way): while it runs, cancel reads "Đóng" and a line
 * says so. Escape and the back gesture close it too, so `onClose` must not drop a running action: keep
 * it (do not reset the mutation), disable the button that opened the dialog until it ends (focusable, so the focus can
 * come back to it) and show its outcome next to that button.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  pendingLabel,
  destructive = false,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean
  title: string
  children: ReactNode
  confirmLabel: string
  /** The confirm button while the action runs ("Đang gỡ…"). */
  pendingLabel: string
  destructive?: boolean
  pending: boolean
  error: string | null
  onConfirm: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()

  useEffect(() => {
    const dialog = ref.current
    if (open) dialog?.showModal()
    else dialog?.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
      onClose={onClose}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-5 text-card-foreground backdrop:bg-black/50"
    >
      {open && (
        <>
          <h2 id={`${id}-title`} className="font-semibold text-lg leading-snug [overflow-wrap:anywhere]">
            {title}
          </h2>
          <div id={`${id}-text`} className="mt-2 flex flex-col gap-2 text-muted-foreground text-sm">
            {children}
          </div>
          <ErrorAlert message={error} className="mt-4 empty:mt-0" />
          {/* Side by side, or one under the other when the text is large. */}
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="outline" className="min-h-11 flex-[1_1_8rem]" onClick={onClose}>
              {pending ? 'Đóng' : 'Huỷ'}
            </Button>
            <Button
              variant={destructive ? 'destructive' : 'default'}
              className="min-h-11 flex-[1_1_8rem]"
              disabled={pending}
              onClick={onConfirm}
            >
              {pending ? pendingLabel : confirmLabel}
            </Button>
          </div>
          <p role="status" className="mt-3 text-muted-foreground text-sm empty:sr-only">
            {pending && 'Đóng hộp thoại không dừng việc đang làm; kết quả sẽ hiện trên màn hình.'}
          </p>
        </>
      )}
    </dialog>
  )
}
