import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { INPUT_CLASS } from '@/components/form-styles'
import { Button } from '@/components/ui/button'
import { errorText, setPassword, storeAccess } from '@/lib/api-access'

/** Generates a page password, or sets the one the owner typed; either way the page is at level `password` after it. */
export function PasswordForm({
  slug,
  change = false,
  onCreated,
}: {
  slug: string
  /** The page already has a password that people use. */
  change?: boolean
  onCreated: (password: string) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const [own, setOwn] = useState('')
  const typed = own.trim()
  const tooShort = typed !== '' && typed.length < MIN_PASSWORD_LENGTH
  const save = useMutation({
    mutationFn: () => setPassword(slug, typed === '' ? {} : { password: typed }),
    onSuccess: ({ password, access }) => {
      onCreated(password)
      storeAccess(queryClient, access)
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!tooShort) save.mutate()
  }

  return (
    <form onSubmit={submit} className="rounded-2xl border border-border bg-card p-4">
      <h3 className="font-semibold text-base">{change ? 'Đổi mật khẩu' : 'Đặt mật khẩu'}</h3>
      <label htmlFor={id} className="mt-2 block text-sm">
        Mật khẩu tự đặt
      </label>
      <input
        id={id}
        type="text"
        value={own}
        onChange={(event) => setOwn(event.target.value)}
        maxLength={MAX_PASSWORD_LENGTH}
        placeholder="Để trống để tạo ngẫu nhiên"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={tooShort}
        aria-describedby={`${id}-hint`}
        className={`mt-1 ${INPUT_CLASS}`}
      />
      <p id={`${id}-hint`} className="mt-1 text-muted-foreground text-xs">
        Ít nhất {MIN_PASSWORD_LENGTH} ký tự.{' '}
        {change ? 'Đổi xong, người đang xem phải nhập mật khẩu mới.' : 'Mật khẩu ngẫu nhiên khó đoán hơn.'}
      </p>
      <Button type="submit" className="mt-3 h-11 px-4" disabled={save.isPending || tooShort}>
        {save.isPending ? 'Đang đặt…' : typed === '' ? 'Tạo mật khẩu ngẫu nhiên' : 'Đặt mật khẩu này'}
      </Button>
      <ErrorAlert
        message={save.isError ? errorText(save.error, 'Không đặt được mật khẩu.') : null}
        className="mt-3 empty:mt-0"
      />
    </form>
  )
}
