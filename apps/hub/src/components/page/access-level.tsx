import {
  type CatalogPage,
  type PageAccess,
  SETTABLE_VISIBILITIES,
  type SetVisibility,
  VISIBILITY_LABELS,
} from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Globe, KeyRound, Link2, Lock, type LucideIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { CHOICE_CLASS } from '@/components/form-styles'
import { PasswordForm } from '@/components/page/password-form'
import { Button } from '@/components/ui/button'
import { errorText, setVisibility, storeAccess } from '@/lib/api-access'

type Level = SetVisibility['visibility']

const LEVELS: Record<Level, { icon: LucideIcon; text: string }> = {
  private: { icon: Lock, text: 'Chỉ bạn xem được, sau khi đăng nhập docs-hub.' },
  password: { icon: KeyRound, text: 'Ai có địa chỉ và mật khẩu của trang thì xem được.' },
  link: { icon: Link2, text: 'Ai có link chia sẻ còn hạn thì xem được, không cần mật khẩu.' },
  public: { icon: Globe, text: 'Ai có địa chỉ cũng xem được.' },
}

/** The current level and the form that changes it. */
export function AccessLevel({
  page,
  access,
  onPassword,
}: {
  page: CatalogPage
  access: PageAccess
  onPassword: (password: string) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const current = access.visibility as Level
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<Level>(current)
  const [asking, setAsking] = useState(false)
  const change = useMutation({
    mutationFn: (level: Level) => setVisibility(page.slug, level),
    onSuccess: (next) => {
      storeAccess(queryClient, next)
      setOpen(false)
      setAsking(false)
    },
  })
  const { icon: Icon, text } = LEVELS[current]
  const error = change.isError ? errorText(change.error, 'Không đổi được mức truy cập.') : null

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="flex items-center gap-2 font-medium">
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        {VISIBILITY_LABELS[current]}
      </p>
      <p className="mt-1 text-muted-foreground text-sm">{text}</p>

      <details
        className="mt-2"
        open={open}
        onToggle={(event) => {
          setOpen(event.currentTarget.open)
          // Every visit starts from the level in force.
          if (event.currentTarget.open) {
            setChosen(current)
            change.reset()
          }
        }}
      >
        <DisclosureSummary>Đổi mức truy cập</DisclosureSummary>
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
                setOpen(false)
                onPassword(password)
              }}
            />
          </div>
        ) : (
          <>
            {chosen === 'password' && current !== 'password' && (
              <p className="mt-2 text-sm">Trang dùng lại mật khẩu đã đặt trước đây; bạn có thể đổi ngay sau đó.</p>
            )}
            <Button
              className="mt-3 h-11 px-4"
              disabled={chosen === current || change.isPending}
              onClick={() => (chosen === 'public' ? setAsking(true) : change.mutate(chosen))}
            >
              {change.isPending ? 'Đang đổi…' : 'Áp dụng'}
            </Button>
          </>
        )}
        <p className="mt-2 text-muted-foreground text-xs">Thay đổi có hiệu lực trong khoảng 30 giây.</p>
        <ErrorAlert message={asking ? null : error} className="mt-3 empty:mt-0" />
      </details>

      <ConfirmDialog
        open={asking}
        title={`Để “${page.title}” ở mức Công khai?`}
        confirmLabel="Để công khai"
        pending={change.isPending}
        error={asking ? error : null}
        onConfirm={() => change.mutate('public')}
        onClose={() => {
          setAsking(false)
          change.reset()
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
