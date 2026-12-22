import { AlertDialog } from '@base-ui/react/alert-dialog'
import { type CustomerChange, type CustomerNames, formatDateTime, type PageVersion } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { CustomerChoice } from '@/components/publish/customer-choice'
import { Button } from '@/components/ui/button'
import { ApiError, pagesQuery } from '@/lib/api'
import { accessQuery, whenOnline } from '@/lib/api-access'
import { snapshotsQuery } from '@/lib/api-snapshots'
import { restoreKey, restoreVersion, versionsQuery } from '@/lib/api-versions'
import { accessResetText, givenAwayText, notGivenAwayText, unclearChangeText } from '@/lib/customer-outcome'
import { useCustomerAnswer } from '@/lib/use-customer-answer'
import { isAlreadyCurrent, restoreErrorMessage, restoreUnclear } from '@/lib/versions/errors'
import { aboutVersion, versionName } from '@/lib/versions/labels'
import { useSessionEnd } from '@/lib/versions/use-session-end'

/**
 * Says what restoring does, then does it. `onRestored` gets the commit of the new version and, after a change of
 * customer, what became of the access.
 */
export function RestoreDialog({
  slug,
  version,
  gone,
  open,
  onClose,
  onRestored,
}: {
  slug: string
  version: PageVersion
  /** The page was taken down, and stays so whatever is restored. */
  gone: boolean
  open: boolean
  onClose: () => void
  onRestored: (commit: string, note: string | null) => void
}) {
  const queryClient = useQueryClient()
  // Only the hub knows the customer of the old version: it names both when the restore would change it (409).
  const [customer, setCustomer] = useState<CustomerNames | null>(null)
  const { answer, setAnswer, forget } = useCustomerAnswer(customer)
  const [missing, setMissing] = useState(false)
  /** The answer sent with an attempt whose result is unknown: the hub may have used it. */
  const [unclear, setUnclear] = useState<CustomerChange | null>(null)
  const choice = useRef<HTMLDivElement>(null)
  const restore = useMutation({
    mutationKey: [...restoreKey(slug), version.commit],
    // The screen may be opened again much later, and then it says how the restore ended (useLeftRestore).
    gcTime: Number.POSITIVE_INFINITY,
    // The answer goes with the names it was given for: the hub asks again when it finds others.
    // Without a network nothing is sent, so the screen can say so instead of "not known".
    mutationFn: (sent: CustomerChange | null) =>
      whenOnline(() => restoreVersion(slug, version.commit, sent, sent && customer)),
    // A new version means that no earlier attempt went through: it would have been "already current".
    onSuccess: ({ commit, accessReset }) => {
      onRestored(commit, accessReset ? accessResetText(accessReset, gone) : null)
      finish()
    },
    onError: (error, sent) => {
      if (error instanceof ApiError && error.code === 'customer_change_required' && error.customer) {
        setCustomer(error.customer)
      }
      // The first one: if it went through, the next ones found the content restored already.
      if (restoreUnclear(error) && sent) setUnclear((first) => first ?? sent)
    },
    // After an error too: most of them mean that the list on the screen is out of date.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: versionsQuery(slug).queryKey })
      void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey })
      // Another customer resets the access of the page and deletes its saved app data.
      void queryClient.invalidateQueries({ queryKey: accessQuery(slug).queryKey })
      void queryClient.invalidateQueries({ queryKey: snapshotsQuery(slug).queryKey })
    },
  })
  useSessionEnd(restore.error)
  /** In the dialog the question replaces the hub's refusal: it is what the owner has to answer. */
  const asking = customer !== null
  useEffect(() => {
    if (asking) choice.current?.focus()
  }, [asking])
  const finish = () => {
    restore.reset()
    setCustomer(null)
    // The next time the dialog opens it asks again: an answer is for one attempt, not for the version.
    forget()
    setUnclear(null)
    setMissing(false)
    onClose()
  }
  const close = () => {
    // Closing never stops a restore on its way: its outcome shows next to the list (ConfirmDialog does the same).
    if (restore.isPending) return onClose()
    finish()
  }
  const submit = () => {
    if (asking && answer === null) {
      setMissing(true)
      choice.current?.focus()
      return
    }
    restore.mutate(answer)
  }
  const asked = restore.error instanceof ApiError && restore.error.code === 'customer_change_required'
  // An unclear attempt, or one that finds the content restored already, says which answer the hub may have used.
  const earlier =
    unclear && (restoreUnclear(restore.error) || isAlreadyCurrent(restore.error))
      ? unclearChangeText(unclear, answer, gone, false)
      : ''
  // Another device restored it first, maybe as a corrected name: this transfer was not made.
  const notGiven =
    restore.variables === 'transfer' && !unclear && isAlreadyCurrent(restore.error) ? notGivenAwayText(gone) : ''
  const failure = restore.isError
    ? [restoreErrorMessage(restore.error), earlier, notGiven].filter(Boolean).join(' ')
    : null
  /** A failure that came after the dialog was closed, shown below the list and focused like a success. */
  const failedLater = open || !failure ? null : aboutVersion(version, failure)
  const failed = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (failedLater) failed.current?.focus()
  }, [failedLater])

  return (
    <>
      <AlertDialog.Root open={open} onOpenChange={(next) => !next && close()}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
          <AlertDialog.Popup className="-translate-y-1/2 fixed inset-x-4 top-1/2 z-50 mx-auto max-h-[85dvh] max-w-md overflow-y-auto rounded-2xl border border-border bg-popover p-5 text-popover-foreground shadow-lg outline-none">
            <AlertDialog.Title className="font-semibold text-lg">Khôi phục phiên bản này?</AlertDialog.Title>
            <p className="mt-2 rounded-lg bg-muted p-3 text-sm [overflow-wrap:anywhere]">
              <span className="block font-medium">{versionName(slug, version)}</span>
              <span className="text-muted-foreground">{formatDateTime(version.createdAt)}</span>
            </p>
            <AlertDialog.Description
              render={<div />}
              className="mt-3 flex flex-col gap-2 text-muted-foreground text-sm leading-relaxed"
            >
              <p>
                Một phiên bản mới được tạo với nội dung của bản này, gồm mọi file và cả thông tin mô tả. Các phiên bản
                hiện có vẫn còn nguyên trong lịch sử, không mất gì.
              </p>
              {gone ? (
                <p>
                  Trang đang ở trạng thái Đã gỡ và vẫn như vậy sau khi khôi phục: chưa ai mở được cho tới khi bạn đặt
                  trang trở lại trong mục Quyền truy cập.
                </p>
              ) : (
                <>
                  {!asking && <p>Nếu bản này ghi một khách hàng khác, bạn sẽ được hỏi trước khi khôi phục.</p>}
                  <p>Phiên bản mới được đưa lên mạng sau vài phút. Trong lúc chờ, bản đang chạy vẫn mở được.</p>
                </>
              )}
            </AlertDialog.Description>
            {customer && (
              <div className="mt-4">
                <CustomerChoice
                  ref={choice}
                  names={customer}
                  value={answer}
                  onChange={(change) => {
                    setAnswer(change)
                    setMissing(false)
                  }}
                  gone={gone}
                  missing={missing}
                  disabled={restore.isPending}
                />
              </div>
            )}
            <ErrorAlert
              message={asked && asking ? givenAwayText(restore.error) || null : failure}
              className="mt-3 empty:mt-0"
            />
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <AlertDialog.Close render={<Button variant="outline" className="min-h-11 px-5" />}>
                {restore.isPending ? 'Đóng' : 'Huỷ'}
              </AlertDialog.Close>
              <Button className="min-h-11 px-5" disabled={restore.isPending} onClick={submit}>
                {restore.isPending ? 'Đang khôi phục…' : 'Khôi phục'}
              </Button>
            </div>
            <p role="status" className="mt-3 text-muted-foreground text-sm empty:sr-only">
              {restore.isPending && 'Đóng hộp thoại không dừng việc đang làm; kết quả sẽ hiện trên màn hình.'}
            </p>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      {/* The dialog was closed before the answer came. */}
      <div
        ref={failed}
        tabIndex={-1}
        className="rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-foreground"
      >
        <ErrorAlert message={failedLater} className="mt-3 empty:mt-0" />
      </div>
    </>
  )
}
