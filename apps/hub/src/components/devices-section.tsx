import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Section } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { errorText, signOutDevices } from '@/lib/api-access'

/** For a lost phone: ends every other sign-in at once. */
export function DevicesSection() {
  const [asking, setAsking] = useState(false)
  const [done, setDone] = useState(false)
  const signOut = useMutation({
    mutationFn: signOutDevices,
    onSuccess: () => {
      setAsking(false)
      setDone(true)
    },
  })

  return (
    <Section id="devices-heading" title="Thiết bị khác">
      <p className="text-muted-foreground text-sm">
        Dùng khi mất điện thoại hoặc đã đăng nhập ở máy lạ. Đăng xuất hub trên một máy không đóng những trang đã mở trên
        máy đó.
      </p>
      <Button
        variant="outline"
        className="mt-3 h-11 px-4"
        onClick={() => {
          setDone(false)
          setAsking(true)
        }}
      >
        Đăng xuất mọi thiết bị khác
      </Button>
      <p role="status" className="mt-3 text-sm empty:sr-only">
        {done && 'Đã đăng xuất mọi thiết bị khác. Trong khoảng 30 giây, mọi trang đang mở phải vào lại.'}
      </p>
      <ConfirmDialog
        open={asking}
        title="Đăng xuất mọi thiết bị khác?"
        confirmLabel="Đăng xuất"
        destructive
        pending={signOut.isPending}
        error={signOut.isError ? errorText(signOut.error, 'Không đăng xuất được các thiết bị khác.') : null}
        onConfirm={() => signOut.mutate()}
        onClose={() => {
          setAsking(false)
          signOut.reset()
        }}
      >
        <p>Mọi nơi khác đang đăng nhập hub đều bị đăng xuất. Máy này vẫn giữ đăng nhập.</p>
        <p>
          Mọi người đang xem trang, kể cả bạn, phải vào lại: người xem nhập lại mật khẩu hoặc mở lại link chia sẻ. Mật
          khẩu và link không đổi.
        </p>
        <p>Token API không bị ảnh hưởng. Nếu máy bị mất có token, hãy thu hồi token đó ở mục Token API.</p>
      </ConfirmDialog>
    </Section>
  )
}
