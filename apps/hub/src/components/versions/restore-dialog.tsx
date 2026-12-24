import { AlertDialog } from '@base-ui/react/alert-dialog'
import { type CustomerChange, type CustomerNames, formatDateTime, type PageVersion } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { CustomerChoice } from '@/components/publish/customer-choice'
import { DeleteCopies } from '@/components/publish/delete-copies'
import { Button } from '@/components/ui/button'
import { ApiError, pagesQuery } from '@/lib/api'
import { accessQuery, whenOnline } from '@/lib/api-access'
import { snapshotsQuery } from '@/lib/api-snapshots'
import { restoreKey, restoreVersion, versionsQuery } from '@/lib/api-versions'
import { accessResetText, givenAwayText } from '@/lib/customer-outcome'
import { useCustomerAnswer } from '@/lib/use-customer-answer'
import { failedRestoreMessage } from '@/lib/versions/errors'
import { aboutVersion, versionName } from '@/lib/versions/labels'
import { useUnclearAnswer } from '@/lib/versions/use-left-restore'
import { useSessionEnd } from '@/lib/versions/use-session-end'

/**
 * Says what restoring does, then does it. `onRestored` gets the commit of the new version and, after a change of
 * customer, what became of the access.
 */
export function RestoreDialog({
  slug,
  version,
  gone,
  isApp,
  open,
  onClose,
  onRestored,
}: {
  slug: string
  version: PageVersion
  /** The page was taken down, and stays so whatever is restored. */
  gone: boolean
  /** The page may keep data in the browser. */
  isApp: boolean
  open: boolean
  onClose: () => void
  onRestored: (commit: string, note: string | null) => void
}) {
  const queryClient = useQueryClient()
  // Only the hub knows the customer of the old version: it names both when the restore would change it (409).
  const [customer, setCustomer] = useState<CustomerNames | null>(null)
  const { answer, setAnswer, forget } = useCustomerAnswer(customer)
  const [missing, setMissing] = useState(false)
  // Nor does this screen know the list of what is never uploaded: the hub names what the old version adds to it (409).
  const [exclusions, setExclusions] = useState<readonly string[]>([])
  /** The names the owner agreed to; for others the question comes again. */
  const [agreed, setAgreed] = useState<readonly string[] | null>(null)
  const isAgreed = agreed === exclusions
  // The copies of a page that goes to another customer are deleted in any case.
  const needsConsent = exclusions.length > 0 && answer !== 'transfer'
  const choice = useRef<HTMLDivElement>(null)
  const consent = useRef<HTMLInputElement>(null)
  const restore = useMutation({
    mutationKey: [...restoreKey(slug), version.commit],
    // The screen may be opened again much later, and then it says how the restore ended (useLeftRestore).
    gcTime: Number.POSITIVE_INFINITY,
    // The answer goes with the names it was given for: the hub asks again when it finds others.
    // Without a network nothing is sent, so the screen can say so instead of "not known".
    mutationFn: (sent: CustomerChange | null) =>
      whenOnline(() => restoreVersion(slug, version.commit, sent, sent && customer, agreed && [...agreed])),
    // A new version means that no earlier attempt went through: it would have been "already current".
    onSuccess: ({ commit, accessReset }) => {
      onRestored(commit, accessReset ? accessResetText(accessReset, gone) : null)
      finish()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'customer_change_required' && error.customer) {
        setCustomer(error.customer)
      }
      if (error instanceof ApiError && error.code === 'copies_deletion_required') setExclusions(error.exclusions)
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
  useEffect(() => {
    if (exclusions.length > 0) consent.current?.focus()
  }, [exclusions])
  const finish = () => {
    restore.reset()
    setCustomer(null)
    setExclusions([])
    setAgreed(null)
    // The next time the dialog opens it asks again: an answer is for one attempt, not for the version.
    forget()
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
    if (needsConsent && !isAgreed) {
      setMissing(true)
      consent.current?.focus()
      return
    }
    setMissing(false)
    restore.mutate(answer)
  }
  const askedCopies =
    exclusions.length > 0 && restore.error instanceof ApiError && restore.error.code === 'copies_deletion_required'
  const asked =
    askedCopies || (asking && restore.error instanceof ApiError && restore.error.code === 'customer_change_required')
  const unclear = useUnclearAnswer(slug, version.commit)
  const failure = restore.isError
    ? failedRestoreMessage(restore.error, { sent: restore.variables, chosen: answer, unclear }, gone)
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
                hiện có vẫn còn nguyên trong lịch sử.
              </p>
              {isApp && (
                <p>
                  Đồng bộ dữ liệu cũng bật hoặc tắt theo bản này; danh sách dữ liệu chỉ nằm trên thiết bị không mất tên
                  nào.
                </p>
              )}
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
                  missing={missing && answer === null}
                  disabled={restore.isPending}
                />
              </div>
            )}
            {needsConsent && (
              <div className="mt-4">
                <DeleteCopies
                  ref={consent}
                  title={`${askedCopies ? 'Chưa ghi gì. ' : ''}Hub chưa ghi nhận những dữ liệu này là chỉ nằm trên thiết bị, không gửi lên hub:`}
                  names={exclusions}
                  agreed={isAgreed}
                  onChange={(yes) => setAgreed(yes ? exclusions : null)}
                  missing={missing && !isAgreed}
                  disabled={restore.isPending}
                />
              </div>
            )}
            <ErrorAlert message={asked ? givenAwayText(restore.error) || null : failure} className="mt-3 empty:mt-0" />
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
      <div ref={failed} tabIndex={-1} className="rounded-lg focus-visible:outline-2 focus-visible:outline-foreground">
        <ErrorAlert message={failedLater} className="mt-3 empty:mt-0" />
      </div>
    </>
  )
}
