import { useMutationState } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'

/** The key of the mutations that make a password, a share link or an API token: their answer is its only copy. */
export const SECRET_MUTATION = ['secret'] as const

/**
 * Asks before leaving the screen or the hub while a password, share link or token is being made. Its answer is the only
 * place it ever shows: leaving drops it unseen, and a page whose new password nobody saw is locked for every viewer.
 */
export function LeaveGuard() {
  const running = useMutationState({
    filters: { mutationKey: SECRET_MUTATION, status: 'pending' },
    select: (mutation) => mutation.mutationId,
  })
  /** Requests the owner chose to leave: their secret is given up, so they no longer hold anyone back. */
  const given = useRef(new Set<number>())
  const making = running.some((id) => !given.current.has(id))
  const blocker = useBlocker({
    shouldBlockFn: () => true,
    disabled: !making,
    enableBeforeUnload: making,
    withResolver: true,
  })
  // The answer came while the owner was asked: stay, where it shows.
  const { status, reset } = blocker
  useEffect(() => {
    if (!making && status === 'blocked') reset?.()
  }, [making, status, reset])

  return (
    <ConfirmDialog
      open={blocker.status === 'blocked'}
      title="Rời đi lúc đang tạo?"
      confirmLabel="Vẫn rời đi"
      pendingLabel="Vẫn rời đi"
      destructive
      pending={false}
      error={null}
      onConfirm={() => {
        for (const id of running) given.current.add(id)
        blocker.proceed?.()
      }}
      onClose={() => blocker.reset?.()}
    >
      <p>
        Mật khẩu, link chia sẻ hoặc token đang được tạo. Nó chỉ hiện một lần, ở màn hình này: rời đi bây giờ thì không
        ai thấy được nó.
      </p>
      <p>Nếu đó là mật khẩu mới của trang, người xem không vào được cho tới khi bạn đặt mật khẩu khác.</p>
    </ConfirmDialog>
  )
}
