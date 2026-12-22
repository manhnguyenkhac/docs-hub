import { AlertDialog } from '@base-ui/react/alert-dialog'
import { formatDateTime, type PageVersion } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'
import { pagesQuery } from '@/lib/api'
import { restoreVersion, versionsQuery } from '@/lib/api-versions'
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
  const restore = useMutation({
    mutationFn: () => restoreVersion(slug, version.commit),
    onSuccess: ({ commit }) => {
      onRestored(commit)
      onClose()
    },
    // After an error too: most of them mean that the list on the screen is out of date.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: versionsQuery(slug).queryKey })
      void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey })
    },
  })
  useSessionEnd(restore.error)
  const close = () => {
    // The dialog waits for an answer: closing it must not look like the restore was cancelled.
    if (restore.isPending) return
    restore.reset()
    onClose()
  }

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
                <p>
                  Nếu bản này ghi một khách hàng khác, quyền truy cập trở về Riêng tư, mật khẩu bị xoá và mọi link chia
                  sẻ bị thu hồi.
                </p>
                <p>Phiên bản mới được đưa lên mạng sau vài phút. Trong lúc chờ, bản đang chạy vẫn mở được.</p>
              </>
            )}
          </AlertDialog.Description>
          <ErrorAlert
            message={restore.isError ? restoreErrorMessage(restore.error) : null}
            className="mt-3 empty:mt-0"
          />
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close render={<Button variant="outline" className="h-11 px-5" disabled={restore.isPending} />}>
              Huỷ
            </AlertDialog.Close>
            <Button className="h-11 px-5" disabled={restore.isPending} onClick={() => restore.mutate()}>
              {restore.isPending ? 'Đang khôi phục…' : 'Khôi phục'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
