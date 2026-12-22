import { AlertDialog } from '@base-ui/react/alert-dialog'
import { type CustomerNames, formatDateTime, type PageVersion } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { CustomerChoice } from '@/components/publish/customer-choice'
import { Button } from '@/components/ui/button'
import { ApiError, pagesQuery } from '@/lib/api'
import { accessQuery } from '@/lib/api-access'
import { snapshotsQuery } from '@/lib/api-snapshots'
import { restoreVersion, versionsQuery } from '@/lib/api-versions'
import { useCustomerAnswer } from '@/lib/use-customer-answer'
import { restoreErrorMessage } from '@/lib/versions/errors'
import { versionName } from '@/lib/versions/labels'
import { useSessionEnd } from '@/lib/versions/use-session-end'

/** Says what restoring does, then does it. `onRestored` gets the commit of the new version. */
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
  onRestored: (commit: string) => void
}) {
  const queryClient = useQueryClient()
  // Only the hub knows the customer of the old version: it names both when the restore would change it (409).
  const [customer, setCustomer] = useState<CustomerNames | null>(null)
  const { answer, setAnswer } = useCustomerAnswer(customer)
  const [missing, setMissing] = useState(false)
  const choice = useRef<HTMLDivElement>(null)
  const restore = useMutation({
    mutationFn: () => restoreVersion(slug, version.commit, answer),
    onSuccess: ({ commit }) => {
      onRestored(commit)
      finish()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'customer_change_required' && error.customer) {
        setCustomer(error.customer)
      }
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
  /** The question replaces the hub's refusal: it is what the owner has to answer. */
  const asking = customer !== null
  useEffect(() => {
    if (asking) choice.current?.focus()
  }, [asking])
  const finish = () => {
    restore.reset()
    setCustomer(null)
    setMissing(false)
    onClose()
  }
  const close = () => {
    // The dialog waits for an answer: closing it must not look like the restore was cancelled.
    if (restore.isPending) return
    finish()
  }
  const submit = () => {
    if (asking && answer === null) {
      setMissing(true)
      choice.current?.focus()
      return
    }
    restore.mutate()
  }
  const asked = restore.error instanceof ApiError && restore.error.code === 'customer_change_required'

  return (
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
            message={restore.isError && !(asked && asking) ? restoreErrorMessage(restore.error) : null}
            className="mt-3 empty:mt-0"
          />
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close
              render={<Button variant="outline" className="min-h-11 px-5" disabled={restore.isPending} />}
            >
              Huỷ
            </AlertDialog.Close>
            <Button className="min-h-11 px-5" disabled={restore.isPending} onClick={submit}>
              {restore.isPending ? 'Đang khôi phục…' : 'Khôi phục'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
