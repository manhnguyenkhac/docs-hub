import {
  type CatalogPage,
  type PageAccess,
  SETTABLE_VISIBILITIES,
  type SetVisibility,
  VISIBILITY_LABELS,
} from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Globe, KeyRound, Link2, Lock, type LucideIcon } from 'lucide-react'
import { type Ref, useId, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { CHOICE_CLASS } from '@/components/form-styles'
import { PageAddress } from '@/components/page/page-address'
import { PasswordForm } from '@/components/page/password-form'
import { Button } from '@/components/ui/button'
import {
  accessQuery,
  errorText,
  readAccess,
  readSince,
  refreshAccess,
  sendChecked,
  setVisibility,
  storeAccess,
} from '@/lib/api-access'
import { useFocusLater } from '@/lib/use-focus-later'

type Level = SetVisibility['visibility']

const DELAY_TEXT = 'Thay đổi có hiệu lực trong khoảng 30 giây.'

const LEVELS: Record<Level, { icon: LucideIcon; text: string }> = {
  private: { icon: Lock, text: 'Chỉ bạn xem được, sau khi đăng nhập docs-hub.' },
  password: { icon: KeyRound, text: 'Ai có địa chỉ và mật khẩu của trang thì xem được.' },
  link: { icon: Link2, text: 'Ai có link chia sẻ còn hạn thì xem được, không cần mật khẩu.' },
  public: { icon: Globe, text: 'Ai có địa chỉ cũng xem được.' },
}

/** The current level and the form that changes it. `ref` is the card, which takes the focus when it replaces another. */
export function AccessLevel({
  ref,
  page,
  access,
  onPassword,
  onPasswordLost,
}: {
  ref?: Ref<HTMLDivElement>
  page: CatalogPage
  access: PageAccess
  onPassword: (password: string) => void
  onPasswordLost: (lost: boolean) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const summary = useRef<HTMLElement>(null)
  const focusLater = useFocusLater()
  const current = access.visibility as Level
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<Level>(current)
  const [asking, setAsking] = useState(false)
  /** The level was changed on this screen. */
  const [changed, setChanged] = useState(false)
  const change = useMutation({
    mutationFn: (level: Level) =>
      sendChecked(
        () => setVisibility(page.slug, level),
        () => readAccess(queryClient, page.slug),
        (state) => (state.visibility === level ? state : undefined),
      ),
    onSuccess: (next) => {
      storeAccess(queryClient, next)
      setChanged(true)
      setOpen(false)
      setAsking(false)
      // The button that was pressed is hidden in the closed disclosure.
      focusLater(() => summary.current)
    },
    onError: () => refreshAccess(queryClient, page.slug),
  })
  const { icon: Icon, text } = LEVELS[current]
  const error = change.isError
    ? errorText(
        readSince(queryClient, accessQuery(page.slug).queryKey, change.error, change.submittedAt),
        'Không đổi được mức truy cập.',
        'mức truy cập đã đổi chưa',
      )
    : null

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="rounded-2xl border border-border bg-card p-4 focus-visible:outline-2 focus-visible:outline-foreground"
    >
      <p className="flex items-center gap-2 font-medium">
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        {VISIBILITY_LABELS[current]}
      </p>
      <p className="mt-1 text-muted-foreground text-sm">{text}</p>
      {access.url && (current === 'password' || current === 'public') && <PageAddress url={access.url} />}
      {/* The form below says it too, but closes with the change. */}
      {changed && !open && <p className="mt-2 text-sm">{DELAY_TEXT}</p>}

      <details
        className="mt-2"
        open={open}
        onToggle={(event) => {
          setOpen(event.currentTarget.open)
          // Every visit starts from the level in force.
          if (event.currentTarget.open) {
            setChosen(current)
            // A change on its way keeps its outcome.
            if (!change.isPending) change.reset()
          }
        }}
      >
        <DisclosureSummary ref={summary}>Đổi mức truy cập</DisclosureSummary>
        <fieldset className="mt-1 flex flex-col gap-2">
          <legend className="sr-only">Mức truy cập mới</legend>
          {SETTABLE_VISIBILITIES.map((level) => (
            <label key={level} className={CHOICE_CLASS}>
              <input
                type="radio"
                name={id}
                value={level}
                aria-labelledby={`${id}-${level}`}
                aria-describedby={`${id}-${level}-text`}
                checked={chosen === level}
                onChange={() => setChosen(level)}
                className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
              />
              <span className="min-w-0">
                <span id={`${id}-${level}`} className="block font-medium text-sm">
                  {VISIBILITY_LABELS[level]}
                </span>
                <span id={`${id}-${level}-text`} className="block text-muted-foreground text-sm">
                  {LEVELS[level].text}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {chosen === 'password' && !access.hasPassword ? (
          <div className="mt-3">
            <PasswordForm
              slug={page.slug}
              onCreated={(password) => {
                setChanged(true)
                setOpen(false)
                onPassword(password)
              }}
              onLost={(lost) => {
                onPasswordLost(lost)
                // The page may have its password now: this form is then gone with the focus.
                if (lost) focusLater(() => summary.current)
              }}
            />
          </div>
        ) : (
          <>
            {chosen === 'password' && current !== 'password' && (
              <p className="mt-2 text-sm">Trang dùng lại mật khẩu đã đặt trước đây; bạn có thể đổi ngay sau đó.</p>
            )}
            <Button
              className="mt-3 min-h-11 px-4"
              disabled={chosen === current || change.isPending}
              focusableWhenDisabled
              onClick={() => (chosen === 'public' ? setAsking(true) : change.mutate(chosen))}
            >
              {change.isPending ? 'Đang đổi…' : 'Áp dụng'}
            </Button>
          </>
        )}
        <p className="mt-2 text-muted-foreground text-xs">{DELAY_TEXT}</p>
      </details>
      {/* Outside the disclosure: an error stays in sight when it is closed and opened again. */}
      <ErrorAlert message={asking ? null : error} className="mt-3 empty:mt-0" />

      <ConfirmDialog
        open={asking}
        title={`Để “${page.title}” ở mức Công khai?`}
        confirmLabel="Để công khai"
        pendingLabel="Đang đổi…"
        pending={change.isPending}
        error={asking ? error : null}
        onConfirm={() => change.mutate('public')}
        onClose={() => {
          setAsking(false)
          // Still on its way: its outcome shows below the button.
          if (!change.isPending) change.reset()
        }}
      >
        <p>
          Ai có địa chỉ cũng xem được toàn bộ trang, không cần đăng nhập hay mật khẩu. Máy tìm kiếm có thể tìm thấy
          trang.
        </p>
        <p>Chỉ chọn mức này khi trang không có thông tin của khách hàng hay thông tin riêng.</p>
      </ConfirmDialog>
    </div>
  )
}
