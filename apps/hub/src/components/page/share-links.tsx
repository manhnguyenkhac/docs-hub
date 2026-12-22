import { formatDateTime, type PageAccess, SHARE_LINK_DAYS, type ShareLink } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { INPUT_CLASS, SELECT_CLASS } from '@/components/form-styles'
import { SecretOnce } from '@/components/secret-once'
import { Button } from '@/components/ui/button'
import { accessQuery, createShareLink, errorText, revokeShareLink, storeAccess } from '@/lib/api-access'

const nameOf = (link: ShareLink) => link.label || 'Link không đặt tên'

function usage(link: ShareLink): string {
  if (link.useCount === 0) return 'chưa dùng lần nào'
  const last = link.lastUsedAt ? `, lần cuối ${formatDateTime(link.lastUsedAt)}` : ''
  return `đã dùng ${link.useCount} lần${last}`
}

/** Creates, lists and revokes the share links of a page. */
export function ShareLinks({ access }: { access: PageAccess }) {
  const [url, setUrl] = useState<string | null>(null)
  /** The last thing done here. Anything done after it, or another level, makes it old news. */
  const [notice, setNotice] = useState<{ text: string; level: PageAccess['visibility'] } | null>(null)
  // Read once per visit: a link that expires while the screen is open does not matter here, the gate decides.
  const [now] = useState(() => Date.now())
  const isActive = (link: ShareLink) => link.revokedAt === null && Date.parse(link.expiresAt) > now
  const active = access.links.filter(isActive)
  const ended = access.links.filter((link) => !isActive(link))
  const enabled = access.visibility === 'link'

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <h3 className="font-semibold text-base">Link chia sẻ</h3>
      {!enabled && (
        <p className="mt-1 text-sm">
          Trang không ở mức Link chia sẻ nên link không mở được trang. Link còn hạn dùng lại được khi bạn chuyển về mức
          đó.
        </p>
      )}
      {enabled && url === null && <CreateLink slug={access.slug} onStart={() => setNotice(null)} onCreated={setUrl} />}
      {url !== null && (
        <div className="mt-3">
          <SecretOnce
            title="Link đã tạo"
            secret={url}
            warning="Link chỉ hiện một lần này, sau đó không xem lại được. Ai có link đều xem được trang tới khi link hết hạn hoặc bị thu hồi."
            shareable
            onDone={() => setUrl(null)}
          />
        </div>
      )}
      {active.length > 0 ? (
        <ul aria-label="Link còn hạn" className="mt-4 flex flex-col gap-2">
          {active.map((link) => (
            <ActiveLink
              key={link.id}
              slug={access.slug}
              link={link}
              onStart={() => setNotice(null)}
              onRevoked={() => setNotice({ text: `Đã thu hồi ${nameOf(link)}.`, level: access.visibility })}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-muted-foreground text-sm">Không có link nào còn hạn.</p>
      )}
      <p role="status" className="sr-only">
        {notice?.level === access.visibility && notice.text}
      </p>
      {ended.length > 0 && (
        <details className="mt-2">
          <DisclosureSummary>Link đã hết hạn hoặc thu hồi ({ended.length})</DisclosureSummary>
          <ul aria-label="Link đã hết hạn hoặc thu hồi" className="mt-1 flex flex-col gap-2">
            {ended.map((link) => (
              <li key={link.id} className="rounded-xl border border-border p-3 [overflow-wrap:anywhere]">
                <p className="font-medium text-sm">{nameOf(link)}</p>
                <p className="text-muted-foreground text-sm">
                  {link.revokedAt
                    ? `Đã thu hồi ${formatDateTime(link.revokedAt)}`
                    : `Hết hạn ${formatDateTime(link.expiresAt)}`}
                  {` · ${usage(link)}`}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function CreateLink({
  slug,
  onStart,
  onCreated,
}: {
  slug: string
  onStart: () => void
  onCreated: (url: string) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const [label, setLabel] = useState('')
  const [days, setDays] = useState(7)
  const create = useMutation({
    mutationFn: () => createShareLink(slug, { label, days }),
    onSuccess: ({ url, link }) => {
      onCreated(url)
      queryClient.setQueryData(
        accessQuery(slug).queryKey,
        (access) => access && { ...access, links: [link, ...access.links] },
      )
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onStart()
    create.mutate()
  }

  return (
    <form onSubmit={submit} className="mt-3">
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div className="min-w-0">
          <label htmlFor={`${id}-label`} className="text-sm">
            Gửi cho ai (tuỳ chọn)
          </label>
          <input
            id={`${id}-label`}
            type="text"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={100}
            autoComplete="off"
            className={`mt-1 ${INPUT_CLASS}`}
          />
        </div>
        <div>
          <label htmlFor={`${id}-days`} className="text-sm">
            Thời hạn
          </label>
          <select
            id={`${id}-days`}
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
            className={`mt-1 ${SELECT_CLASS}`}
          >
            {SHARE_LINK_DAYS.map((option) => (
              <option key={option} value={option}>
                {option} ngày
              </option>
            ))}
          </select>
        </div>
      </div>
      <Button type="submit" className="mt-3 h-11 px-4" disabled={create.isPending}>
        {create.isPending ? 'Đang tạo…' : 'Tạo link'}
      </Button>
      <ErrorAlert
        message={create.isError ? errorText(create.error, 'Không tạo được link.') : null}
        className="mt-3 empty:mt-0"
      />
    </form>
  )
}

function ActiveLink({
  slug,
  link,
  onStart,
  onRevoked,
}: {
  slug: string
  link: ShareLink
  onStart: () => void
  onRevoked: () => void
}) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const revoke = useMutation({
    mutationFn: () => revokeShareLink(slug, link.id),
    onSuccess: (access) => {
      onRevoked()
      storeAccess(queryClient, access)
    },
  })

  return (
    <li className="flex items-center gap-3 rounded-xl border border-border py-2 pr-2 pl-3 [overflow-wrap:anywhere]">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-sm">{nameOf(link)}</p>
        <p className="text-muted-foreground text-sm">
          Còn hạn tới {formatDateTime(link.expiresAt)} · {usage(link)}
        </p>
      </div>
      <Button
        variant="outline"
        className="h-11 px-3"
        aria-label={`Thu hồi ${nameOf(link)}`}
        onClick={() => {
          onStart()
          setAsking(true)
        }}
      >
        Thu hồi
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Thu hồi “${nameOf(link)}”?`}
        confirmLabel="Thu hồi"
        destructive
        pending={revoke.isPending}
        error={revoke.isError ? errorText(revoke.error, 'Không thu hồi được link.') : null}
        onConfirm={() => revoke.mutate()}
        onClose={() => {
          setAsking(false)
          revoke.reset()
        }}
      >
        <p>
          Trong khoảng 30 giây, link này không mở được trang nữa, kể cả với người đã mở trước đó. Không khôi phục lại
          được; các link khác không đổi.
        </p>
      </ConfirmDialog>
    </li>
  )
}
