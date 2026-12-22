import { formatDateTime, type PageAccess, SHARE_LINK_DAYS, type ShareLink } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { FOCUS_RING, INPUT_CLASS, SELECT_CLASS } from '@/components/form-styles'
import { SECRET_MUTATION } from '@/components/leave-guard'
import { SecretOnce } from '@/components/secret-once'
import { Button } from '@/components/ui/button'
import {
  accessQuery,
  createShareLink,
  errorText,
  OutcomeUnknown,
  readAccess,
  readSince,
  refreshAccess,
  revokeShareLink,
  SecretNotShown,
  sendChecked,
  sendSecret,
  storeAccess,
} from '@/lib/api-access'
import { useFocusLater } from '@/lib/use-focus-later'

const nameOf = (link: ShareLink) => link.label || 'Link không đặt tên'
/** The name that tells links apart where no row is beside it: links without a label get their expiry. */
const fullName = (link: ShareLink) => link.label || `Link không đặt tên, hết hạn ${formatDateTime(link.expiresAt)}`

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
  const card = useRef<HTMLDivElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const focusLater = useFocusLater()

  return (
    <div
      ref={card}
      tabIndex={-1}
      className="rounded-2xl border border-border bg-card p-4 outline-none focus-visible:outline-2 focus-visible:outline-foreground"
    >
      <h3 className="font-semibold text-base">Link chia sẻ</h3>
      {!enabled && (
        <p className="mt-1 text-sm">
          Trang không ở mức Link chia sẻ nên link không mở được trang. Link còn hạn dùng lại được khi bạn chuyển về mức
          đó.
        </p>
      )}
      {/* Where the address shows; the form that takes its place gets the focus when it is put away. */}
      <div ref={slot} tabIndex={-1} className={`${FOCUS_RING} empty:hidden`}>
        {url !== null ? (
          <div className="mt-3">
            <SecretOnce
              title="Link đã tạo"
              secret={url}
              warning="Link chỉ hiện một lần này, sau đó không xem lại được. Ai có link đều xem được trang tới khi link hết hạn hoặc bị thu hồi."
              shareable
              onDone={() => {
                setUrl(null)
                focusLater(() => (slot.current?.firstElementChild ? slot.current : card.current))
              }}
            />
          </div>
        ) : (
          enabled && (
            <CreateLink slug={access.slug} links={access.links} onStart={() => setNotice(null)} onCreated={setUrl} />
          )
        )}
      </div>
      {/* The revoked row is gone: the focus goes to the list it was in. */}
      <div ref={list} tabIndex={-1} className={`mt-4 ${FOCUS_RING}`}>
        {active.length > 0 ? (
          <ul aria-label="Link còn hạn" className="flex flex-col gap-2">
            {active.map((link) => (
              <ActiveLink
                key={link.id}
                slug={access.slug}
                link={link}
                onStart={() => setNotice(null)}
                onRevoked={() => {
                  setNotice({ text: `Đã thu hồi ${fullName(link)}.`, level: access.visibility })
                  focusLater(() => list.current)
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">Không có link nào còn hạn.</p>
        )}
      </div>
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

/** One press of "Tạo link": the links there were before it, and the label it asks for (the hub trims it). */
interface Attempt {
  before: Set<number>
  label: string
}

/** The links that one attempt may have made: new since it started, with its label. */
const madeBy = (attempt: Attempt, links: ShareLink[]) =>
  links.filter((link) => !attempt.before.has(link.id) && link.label === attempt.label)

function CreateLink({
  slug,
  links,
  onStart,
  onCreated,
}: {
  slug: string
  /** Every link of the page, to tell one made by a request whose answer was lost. */
  links: ShareLink[]
  onStart: () => void
  onCreated: (url: string) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const [label, setLabel] = useState('')
  const [days, setDays] = useState(7)
  const create = useMutation({
    mutationFn: (attempt: Attempt) =>
      sendSecret(
        () => createShareLink(slug, { label: attempt.label, days }),
        () => readAccess(queryClient, slug),
        (access) => madeBy(attempt, access.links).map((link) => link.id),
      ),
    onSuccess: ({ url, link }) => {
      onCreated(url)
      queryClient.setQueryData(
        accessQuery(slug).queryKey,
        (access) => access && { ...access, links: [link, ...access.links] },
      )
    },
    onError: () => refreshAccess(queryClient, slug),
    // The answer holds the address: nothing keeps it once the form is gone.
    gcTime: 0,
    // Leaving the screen while it runs asks first.
    mutationKey: SECRET_MUTATION,
  })
  const lost = create.error instanceof SecretNotShown || create.error instanceof OutcomeUnknown
  /**
   * Made by the request whose answer was lost, and not revoked yet. Checked against the list as it is now, which keeps
   * coming: a dropped request can still be carried out after the check.
   */
  const unknown = lost && create.variables ? madeBy(create.variables, links).filter((link) => !link.revokedAt) : []
  const error =
    unknown.length > 0
      ? `${unknown.map((link) => `“${fullName(link)}”`).join(', ')} đã được tạo nhưng địa chỉ chưa hiện ra vì mất kết nối hoặc hub gặp lỗi trước khi trả lời. Không ai có địa chỉ đó: hãy thu hồi ${unknown.length > 1 ? 'các link này' : 'link này'} ở danh sách bên dưới rồi tạo link mới.`
      : create.error instanceof SecretNotShown
        ? null
        : create.isError
          ? errorText(
              readSince(queryClient, accessQuery(slug).queryKey, create.error, create.submittedAt),
              'Không tạo được link.',
              'link đã được tạo chưa',
              false,
            )
          : null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onStart()
    create.mutate({ before: new Set(links.map((link) => link.id)), label: label.trim() })
  }

  return (
    <form onSubmit={submit} className="mt-3">
      {/* Side by side, or one under the other on a narrow screen or with large text. */}
      <div className="flex flex-wrap gap-2">
        <div className="min-w-0 flex-[1_1_10rem]">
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
        <div className="min-w-0 flex-[0_1_7rem]">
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
      <Button type="submit" className="mt-3 min-h-11 px-4" disabled={create.isPending}>
        {create.isPending ? 'Đang tạo…' : 'Tạo link'}
      </Button>
      <ErrorAlert message={error} className="mt-3 empty:mt-0" />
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
    mutationFn: () =>
      sendChecked(
        () => revokeShareLink(slug, link.id),
        () => readAccess(queryClient, slug),
        (access) => (access.links.find((other) => other.id === link.id)?.revokedAt ? access : undefined),
      ),
    onSuccess: (access) => {
      onRevoked()
      storeAccess(queryClient, access)
    },
    onError: () => refreshAccess(queryClient, slug),
  })
  const error = revoke.isError
    ? errorText(
        readSince(queryClient, accessQuery(slug).queryKey, revoke.error, revoke.submittedAt),
        'Không thu hồi được link.',
        'link đã bị thu hồi chưa',
      )
    : null

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-border py-2 pr-2 pl-3 [overflow-wrap:anywhere]">
      {/* The button goes under the text when both do not fit. */}
      <div className="min-w-0 flex-[1_1_10rem]">
        <p className="font-medium text-sm">{nameOf(link)}</p>
        <p className="text-muted-foreground text-sm">
          Còn hạn tới {formatDateTime(link.expiresAt)} · {usage(link)}
        </p>
      </div>
      <Button
        variant="outline"
        className="min-h-11 px-3"
        aria-label={`${revoke.isPending ? 'Đang thu hồi' : 'Thu hồi'} ${fullName(link)}`}
        disabled={revoke.isPending}
        focusableWhenDisabled
        onClick={() => {
          onStart()
          setAsking(true)
        }}
      >
        {revoke.isPending ? 'Đang thu hồi…' : 'Thu hồi'}
      </Button>
      {/* The dialog was closed before the answer came. */}
      <ErrorAlert message={asking ? null : error} className="basis-full empty:sr-only" />
      <ConfirmDialog
        open={asking}
        title={`Thu hồi “${fullName(link)}”?`}
        confirmLabel="Thu hồi"
        pendingLabel="Đang thu hồi…"
        destructive
        pending={revoke.isPending}
        error={error}
        onConfirm={() => revoke.mutate()}
        onClose={() => {
          setAsking(false)
          if (!revoke.isPending) revoke.reset()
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
