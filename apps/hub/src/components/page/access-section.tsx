import { type CatalogPage, type PageAccess, VISIBILITY_LABELS } from '@docs-hub/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban } from 'lucide-react'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorAlert } from '@/components/error-alert'
import { AccessLevel } from '@/components/page/access-level'
import { PasswordForm } from '@/components/page/password-form'
import { ShareLinks } from '@/components/page/share-links'
import { Section } from '@/components/screen'
import { SecretOnce } from '@/components/secret-once'
import { Button } from '@/components/ui/button'
import { accessQuery, errorText, putBack, storeAccess, takeDown } from '@/lib/api-access'

/** Who may open the page: its level, password and share links, and taking it down. */
export function AccessSection({ page }: { page: CatalogPage }) {
  const access = useQuery(accessQuery(page.slug))
  return (
    <Section id="access-heading" title="Quyền truy cập">
      {/* Outlives the parts below, so every change of the level is announced. */}
      <p role="status" className="sr-only">
        {access.data && `Mức truy cập: ${VISIBILITY_LABELS[access.data.visibility]}`}
      </p>
      {access.data ? (
        access.data.visibility === 'gone' ? (
          <GonePage slug={page.slug} />
        ) : (
          <OpenPage page={page} access={access.data} />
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
            className="mt-3 h-11 px-4"
            disabled={access.isFetching}
            onClick={() => void access.refetch()}
          >
            Thử lại
          </Button>
        </>
      )}
    </Section>
  )
}

function OpenPage({ page, access }: { page: CatalogPage; access: PageAccess }) {
  // Kept here, above the forms: a new password changes the level, which replaces the form that made it.
  const [password, setPassword] = useState<string | null>(null)
  const showLinks = access.visibility === 'link' || access.links.length > 0

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <AccessLevel page={page} access={access} onPassword={setPassword} />
      {password !== null && (
        <SecretOnce
          title="Mật khẩu của trang"
          secret={password}
          warning="Mật khẩu chỉ hiện một lần này, sau đó không xem lại được. Hãy lưu hoặc gửi cho người xem ngay."
          onDone={() => setPassword(null)}
        />
      )}
      {password === null && access.visibility === 'password' && (
        <PasswordForm slug={page.slug} change onCreated={setPassword} />
      )}
      {showLinks && <ShareLinks access={access} />}
      <TakeDown page={page} />
    </div>
  )
}

function TakeDown({ page }: { page: CatalogPage }) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const down = useMutation({
    mutationFn: () => takeDown(page.slug),
    onSuccess: (access) => storeAccess(queryClient, access),
  })

  return (
    <div className="border-border border-t pt-4">
      <p className="text-muted-foreground text-sm">
        Gỡ trang khi không muốn ai xem nữa. Nội dung trên GitHub vẫn còn và có thể đặt trang trở lại.
      </p>
      <Button variant="destructive" className="mt-2 h-11 px-4" onClick={() => setAsking(true)}>
        <Ban aria-hidden="true" />
        Gỡ trang
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Gỡ trang “${page.title}”?`}
        confirmLabel="Gỡ trang"
        destructive
        pending={down.isPending}
        error={down.isError ? errorText(down.error, 'Không gỡ được trang.') : null}
        onConfirm={() => down.mutate()}
        onClose={() => {
          setAsking(false)
          down.reset()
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

function GonePage({ slug }: { slug: string }) {
  const queryClient = useQueryClient()
  const back = useMutation({
    mutationFn: () => putBack(slug),
    onSuccess: (access) => storeAccess(queryClient, access),
  })

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="flex items-center gap-2 font-medium">
        <Ban aria-hidden="true" className="size-5 shrink-0" />
        Trang đã được gỡ
      </p>
      <p className="mt-1 text-muted-foreground text-sm">
        Không ai mở được trang, kể cả bạn. Đặt trở lại thì trang ở mức Riêng tư; link chia sẻ cũ không dùng lại được.
      </p>
      <Button className="mt-3 h-11 px-4" disabled={back.isPending} onClick={() => back.mutate()}>
        {back.isPending ? 'Đang đặt trở lại…' : 'Đặt trang trở lại'}
      </Button>
      <ErrorAlert
        message={back.isError ? errorText(back.error, 'Không đặt trang trở lại được.') : null}
        className="mt-3 empty:mt-0"
      />
    </div>
  )
}
