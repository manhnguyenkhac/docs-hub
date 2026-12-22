import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorAlert } from '@/components/error-alert'
import { Section } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { answerLost, errorText, signOutDevices, whenOnline } from '@/lib/api-access'

/** For a lost phone: ends every other sign-in at once. */
export function DevicesSection() {
  const [asking, setAsking] = useState(false)
  const [done, setDone] = useState(false)
  const signOut = useMutation({
    mutationFn: () => whenOnline(signOutDevices),
    onSuccess: () => {
      setAsking(false)
      setDone(true)
    },
  })
  const error = !signOut.isError
    ? null
    : answerLost(signOut.error)
      ? 'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ các thiết bị khác đã bị đăng xuất chưa. Đăng xuất lại cũng an toàn.'
      : errorText(signOut.error, 'Không đăng xuất được các thiết bị khác.')

  return (
    <Section id="devices-heading" title="Thiết bị khác">
      <p className="text-muted-foreground text-sm">
        Dùng khi mất điện thoại hoặc đã đăng nhập ở máy lạ. Đăng xuất hub trên một máy không đóng những trang đã mở trên
        máy đó.
      </p>
      <Button
        variant="outline"
        className="mt-3 min-h-11 px-4"
        disabled={signOut.isPending}
        focusableWhenDisabled
        onClick={() => {
          setDone(false)
          setAsking(true)
        }}
      >
        {signOut.isPending ? 'Đang đăng xuất…' : 'Đăng xuất mọi thiết bị khác'}
      </Button>
      <p role="status" className="mt-3 text-sm empty:sr-only">
        {done && 'Đã đăng xuất mọi thiết bị khác. Trong khoảng 30 giây, mọi trang đang mở phải vào lại.'}
      </p>
      {/* The dialog was closed before the answer came. Asking again is safe: it only ends sessions. */}
      <ErrorAlert message={asking ? null : error} className="mt-3 empty:mt-0" />
      <ConfirmDialog
        open={asking}
        title="Đăng xuất mọi thiết bị khác?"
        confirmLabel="Đăng xuất"
        pendingLabel="Đang đăng xuất…"
        destructive
        pending={signOut.isPending}
        error={error}
        onConfirm={() => signOut.mutate()}
        onClose={() => {
          setAsking(false)
          if (!signOut.isPending) signOut.reset()
        }}
      >
        <p>Mọi nơi khác đang đăng nhập hub đều bị đăng xuất. Máy này vẫn giữ đăng nhập.</p>
        <p>
          Mọi người đang xem trang, kể cả bạn, phải vào lại: người xem nhập lại mật khẩu hoặc mở lại link chia sẻ. Mật
          khẩu và link không đổi.
        </p>
        <p>Token API không bị ảnh hưởng. Nếu máy bị mất có token, hãy thu hồi token đó ở mục Token API.</p>
        <p>
          Link chia sẻ cũng vẫn dùng được: kiểm tra và thu hồi link lạ ở mục Quyền truy cập trên màn hình của từng
          trang.
        </p>
      </ConfirmDialog>
    </Section>
  )
}
