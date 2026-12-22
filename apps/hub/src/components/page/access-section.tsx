import { type CatalogPage, type PageAccess, VISIBILITY_LABELS } from '@docs-hub/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { Ban, History } from 'lucide-react'
import { type Ref, type RefObject, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorAlert } from '@/components/error-alert'
import { FOCUS_RING } from '@/components/form-styles'
import { AccessLevel } from '@/components/page/access-level'
import { PasswordForm } from '@/components/page/password-form'
import { ShareLinks } from '@/components/page/share-links'
import { Section } from '@/components/screen'
import { SecretOnce } from '@/components/secret-once'
import { StaleNotice } from '@/components/stale-notice'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  accessQuery,
  errorText,
  putBack,
  readAccess,
  readSince,
  refreshAccess,
  sendChecked,
  storeAccess,
  takeDown,
} from '@/lib/api-access'
import { useFocusLater } from '@/lib/use-focus-later'

/** Who may open the page: its level, password and share links, and taking it down. */
export function AccessSection({ page }: { page: CatalogPage }) {
  const access = useQuery(accessQuery(page.slug))
  /** The first card, the level or the taken-down notice. */
  const card = useRef<HTMLDivElement>(null)
  const focusLater = useFocusLater()
  // Taking down and putting back replace the card the owner was on.
  const focusCard = () => focusLater(() => card.current)
  return (
    <Section id="access-heading" title="Quyền truy cập">
      {/* Outlives the parts below, so every change of the level is announced. */}
      <p role="status" className="sr-only">
        {access.data && `Mức truy cập: ${VISIBILITY_LABELS[access.data.visibility]}`}
      </p>
      <StaleNotice
        show={access.isError && access.data !== undefined}
        what="mức truy cập và link dưới đây"
        checking={access.isFetching}
        onCheck={() => void access.refetch()}
        className="mb-4"
      />
      {access.data ? (
        access.data.visibility === 'gone' ? (
          <GonePage ref={card} slug={page.slug} onPutBack={focusCard} />
        ) : (
          <OpenPage page={page} access={access.data} card={card} onTakenDown={focusCard} />
        )
      ) : access.isPending ? (
        <div aria-busy="true" className="h-56 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải quyền truy cập…</span>
        </div>
      ) : (
        <>
          <ErrorAlert message={errorText(access.error, 'Không tải được quyền truy cập.')} />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={access.isFetching}
            onClick={() => void access.refetch()}
          >
            Thử lại
          </Button>
        </>
      )}
      <Link
        to="/access-log"
        search={{ slug: page.slug }}
        className={cn(buttonVariants({ variant: 'outline' }), 'mt-4 min-h-11 px-4')}
      >
        <History aria-hidden="true" />
        Xem nhật ký truy cập
      </Link>
    </Section>
  )
}

const PASSWORD_LOST =
  'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ trang đã có mật khẩu mới chưa. Nếu đã có, chưa ai biết mật khẩu đó: hãy đặt mật khẩu lại.'

function OpenPage({
  page,
  access,
  card,
  onTakenDown,
}: {
  page: CatalogPage
  access: PageAccess
  card: RefObject<HTMLDivElement | null>
  onTakenDown: () => void
}) {
  // Kept here, above the forms: a new password changes the level, which replaces the form that made it.
  const [password, setPassword] = useState<string | null>(null)
  /** A password may have been set while its answer, the only one that carries it, was lost. */
  const [passwordLost, setPasswordLost] = useState(false)
  const slot = useRef<HTMLDivElement>(null)
  const focusLater = useFocusLater()
  const showLinks = access.visibility === 'link' || access.links.length > 0
  const showPassword = (next: string) => {
    setPassword(next)
    setPasswordLost(false)
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <AccessLevel ref={card} page={page} access={access} onPassword={showPassword} onPasswordLost={setPasswordLost} />
      <ErrorAlert message={passwordLost ? PASSWORD_LOST : null} className="empty:sr-only" />
      {/* Where the password shows; what takes its place gets the focus when it is put away. */}
      <div ref={slot} tabIndex={-1} className={`${FOCUS_RING} empty:hidden`}>
        {password !== null ? (
          <SecretOnce
            title="Mật khẩu của trang"
            secret={password}
            warning="Mật khẩu chỉ hiện một lần này, sau đó không xem lại được. Hãy lưu hoặc gửi cho người xem ngay."
            onDone={() => {
              setPassword(null)
              focusLater(() => (slot.current?.firstElementChild ? slot.current : card.current))
            }}
          />
        ) : (
          access.visibility === 'password' && (
            <PasswordForm slug={page.slug} change onCreated={showPassword} onLost={setPasswordLost} />
          )
        )}
      </div>
      {showLinks && <ShareLinks access={access} />}
      <TakeDown page={page} onDone={onTakenDown} />
    </div>
  )
}

function TakeDown({ page, onDone }: { page: CatalogPage; onDone: () => void }) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const down = useMutation({
    mutationFn: () =>
      sendChecked(
        () => takeDown(page.slug),
        () => readAccess(queryClient, page.slug),
        (state) => (state.visibility === 'gone' ? state : undefined),
      ),
    onSuccess: (access) => {
      storeAccess(queryClient, access)
      onDone()
    },
    onError: () => refreshAccess(queryClient, page.slug),
  })
  const error = down.isError
    ? errorText(
        readSince(queryClient, accessQuery(page.slug).queryKey, down.error, down.submittedAt),
        'Không gỡ được trang.',
        'trang đã được gỡ chưa',
      )
    : null

  return (
    <div className="border-border border-t pt-4">
      <p className="text-muted-foreground text-sm">
        Gỡ trang khi không muốn ai xem nữa. Nội dung trên GitHub vẫn còn và có thể đặt trang trở lại.
      </p>
      <Button
        variant="destructive"
        className="mt-2 min-h-11 px-4"
        disabled={down.isPending}
        focusableWhenDisabled
        onClick={() => setAsking(true)}
      >
        <Ban aria-hidden="true" />
        {down.isPending ? 'Đang gỡ…' : 'Gỡ trang'}
      </Button>
      {/* The dialog was closed before the answer came. */}
      <ErrorAlert message={asking ? null : error} className="mt-3 empty:mt-0" />
      <ConfirmDialog
        open={asking}
        title={`Gỡ trang “${page.title}”?`}
        confirmLabel="Gỡ trang"
        pendingLabel="Đang gỡ…"
        destructive
        pending={down.isPending}
        error={error}
        onConfirm={() => down.mutate()}
        onClose={() => {
          setAsking(false)
          if (!down.isPending) down.reset()
        }}
      >
        <p>
          Trong khoảng 30 giây, mọi người mở trang, kể cả bạn và kể cả qua địa chỉ của phiên bản cũ, chỉ còn thấy thông
          báo trang đã gỡ.
        </p>
        <p>
          Mật khẩu của trang bị xoá, mọi link chia sẻ bị thu hồi và không dùng lại được. Khi đặt trở lại, trang ở mức
          Riêng tư chứ không về mức cũ.
        </p>
      </ConfirmDialog>
    </div>
  )
}

function GonePage({ ref, slug, onPutBack }: { ref: Ref<HTMLDivElement>; slug: string; onPutBack: () => void }) {
  const queryClient = useQueryClient()
  const back = useMutation({
    mutationFn: () =>
      sendChecked(
        () => putBack(slug),
        () => readAccess(queryClient, slug),
        (state) => (state.visibility === 'gone' ? undefined : state),
      ),
    onSuccess: (access) => {
      storeAccess(queryClient, access)
      onPutBack()
    },
    onError: () => refreshAccess(queryClient, slug),
  })

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="rounded-2xl border border-border bg-card p-4 outline-none focus-visible:outline-2 focus-visible:outline-foreground"
    >
      <p className="flex items-center gap-2 font-medium">
        <Ban aria-hidden="true" className="size-5 shrink-0" />
        Trang đã được gỡ
      </p>
      <p className="mt-1 text-muted-foreground text-sm">
        Không ai mở được trang, kể cả bạn. Đặt trở lại thì trang ở mức Riêng tư; link chia sẻ cũ không dùng lại được.
      </p>
      <Button
        className="mt-3 min-h-11 px-4"
        disabled={back.isPending}
        focusableWhenDisabled
        onClick={() => back.mutate()}
      >
        {back.isPending ? 'Đang đặt trở lại…' : 'Đặt trang trở lại'}
      </Button>
      <ErrorAlert
        message={
          back.isError
            ? errorText(
                readSince(queryClient, accessQuery(slug).queryKey, back.error, back.submittedAt),
                'Không đặt trang trở lại được.',
                'trang đã được đặt trở lại chưa',
              )
            : null
        }
        className="mt-3 empty:mt-0"
      />
    </div>
  )
}
