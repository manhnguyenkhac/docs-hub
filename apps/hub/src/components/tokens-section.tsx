import { type ApiTokenInfo, formatDateTime, type TokenScope } from '@docs-hub/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { CHOICE_CLASS, FOCUS_RING, INPUT_CLASS } from '@/components/form-styles'
import { SECRET_MUTATION } from '@/components/leave-guard'
import { Section } from '@/components/screen'
import { SecretOnce } from '@/components/secret-once'
import { StaleNotice } from '@/components/stale-notice'
import { Button } from '@/components/ui/button'
import {
  createToken,
  errorText,
  OutcomeUnknown,
  readSince,
  readTokens,
  revokeToken,
  SecretNotShown,
  sendChecked,
  sendSecret,
  tokensQuery,
} from '@/lib/api-access'
import { useFocusLater } from '@/lib/use-focus-later'

const SCOPE_NAMES: Record<TokenScope, string> = {
  'pages:write': 'Đăng và sửa trang',
  'deploys:report': 'Báo kết quả deploy',
  'sync:import': 'Nhập dữ liệu ứng dụng',
  'backup:read': 'Đọc bản sao lưu',
}

/**
 * The scopes a program uses today. `sync:import` has no endpoint yet (TOKEN_ROUTES in the Worker), and a token made now
 * would gain its rights on its own when that arrives. `backup:read` has some, but nothing calls them with a token yet, and
 * it would hand out the app data of every page.
 */
const OFFERED_SCOPES: { scope: TokenScope; text: string }[] = [
  {
    scope: 'pages:write',
    text: 'Cho lệnh docs-hub push và trợ lý AI trên máy của bạn: đọc nội dung và lịch sử của mọi trang (cả trang riêng tư), đăng, sửa và khôi phục trang.',
  },
  {
    scope: 'deploys:report',
    text: 'Cho GitHub Actions của repo nội dung: chỉ gửi được trạng thái deploy của trang.',
  },
]

const scopeNames = (token: ApiTokenInfo) => token.scopes.map((scope) => SCOPE_NAMES[scope] ?? scope).join(', ')

/** API tokens for programs: create, list, revoke. */
export function TokensSection() {
  const tokens = useQuery(tokensQuery)
  const [created, setCreated] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const active = tokens.data?.tokens.filter((token) => token.revokedAt === null) ?? []
  const revoked = tokens.data?.tokens.filter((token) => token.revokedAt !== null) ?? []
  const slot = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const focusLater = useFocusLater()

  return (
    <Section id="tokens-heading" title="Token API">
      <p className="text-muted-foreground text-sm">
        Token cho phép một chương trình dùng docs-hub thay bạn. Token không mở được trang cho người khác xem và không
        tạo được token khác.
      </p>
      {/* Where the token shows; the form that takes its place gets the focus when it is put away. */}
      <div ref={slot} tabIndex={-1} className={`mt-4 ${FOCUS_RING}`}>
        {created === null ? (
          <CreateToken tokens={tokens.data?.tokens} onCreated={setCreated} />
        ) : (
          <SecretOnce
            title="Token đã tạo"
            secret={created}
            warning="Token chỉ hiện một lần này, sau đó không xem lại được. Ai có token đều dùng được các quyền của nó tới khi bạn thu hồi."
            onDone={() => {
              setCreated(null)
              focusLater(() => slot.current)
            }}
          />
        )}
      </div>

      <StaleNotice
        show={tokens.isError && tokens.data !== undefined}
        what="danh sách token dưới đây"
        checking={tokens.isFetching}
        onCheck={() => void tokens.refetch()}
        className="mt-4"
      />
      {tokens.isPending ? (
        <div aria-busy="true" className="mt-4 h-20 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải token…</span>
        </div>
      ) : !tokens.data ? (
        <div className="mt-4">
          <ErrorAlert message={errorText(tokens.error, 'Không tải được danh sách token.')} />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={tokens.isFetching}
            onClick={() => void tokens.refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : (
        // The revoked row is gone: the focus goes to the list it was in.
        <div ref={list} tabIndex={-1} className={`mt-4 ${FOCUS_RING}`}>
          {active.length === 0 ? (
            <p className="text-muted-foreground text-sm">Không có token nào đang dùng được.</p>
          ) : (
            <ul aria-label="Token đang dùng được" className="flex flex-col gap-2">
              {active.map((token) => (
                <ActiveToken
                  key={token.id}
                  token={token}
                  onRevoked={() => {
                    setNotice(`Đã thu hồi ${token.name}.`)
                    focusLater(() => list.current)
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      )}
      <p role="status" className="sr-only">
        {notice}
      </p>
      {revoked.length > 0 && (
        <details className="mt-2">
          <DisclosureSummary>Token đã thu hồi ({revoked.length})</DisclosureSummary>
          <ul aria-label="Token đã thu hồi" className="mt-1 flex flex-col gap-2">
            {revoked.map((token) => (
              <li key={token.id} className="rounded-xl border border-border p-3 [overflow-wrap:anywhere]">
                <p className="font-medium text-sm">{token.name}</p>
                <p className="text-muted-foreground text-sm">
                  Đã thu hồi {formatDateTime(token.revokedAt ?? '')} · {scopeNames(token)}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  )
}

/** One press of "Tạo token": the tokens there were before it (null when not loaded), and the name it asks for. */
interface Attempt {
  before: Set<number> | null
  name: string
}

/** The tokens that one attempt may have made: new since it started, with its name. */
const madeBy = (attempt: Attempt, tokens: ApiTokenInfo[]) =>
  tokens.filter((token) => attempt.before !== null && !attempt.before.has(token.id) && token.name === attempt.name)

function CreateToken({
  tokens,
  onCreated,
}: {
  /** Every token, to tell one made by a request whose answer was lost; undefined while the list is not loaded. */
  tokens: ApiTokenInfo[] | undefined
  onCreated: (token: string) => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<TokenScope[]>([])
  const create = useMutation({
    mutationFn: (attempt: Attempt) =>
      sendSecret(
        () => createToken({ name: attempt.name, scopes }),
        () => readTokens(queryClient),
        // Without the list from before, a new token cannot be told apart.
        ({ tokens: now }) => (attempt.before ? madeBy(attempt, now).map((token) => token.id) : null),
      ),
    onSuccess: ({ token, info }) => {
      onCreated(token)
      queryClient.setQueryData(tokensQuery.queryKey, (data) => data && { tokens: [info, ...data.tokens] })
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey }),
    // The answer holds the token: nothing keeps it once the form is gone.
    gcTime: 0,
    // Leaving the screen while it runs asks first.
    mutationKey: SECRET_MUTATION,
  })
  const lost = create.error instanceof SecretNotShown || create.error instanceof OutcomeUnknown
  /**
   * Made by the request whose answer was lost, and not revoked yet. Checked against the list as it is now, which keeps
   * coming: a dropped request can still be carried out after the check.
   */
  const unknown =
    lost && create.variables && tokens ? madeBy(create.variables, tokens).filter((token) => !token.revokedAt) : []
  const error =
    unknown.length > 0
      ? `Token ${unknown.map((token) => `“${token.name}”`).join(', ')} đã được tạo nhưng chưa hiện ra vì mất kết nối hoặc hub gặp lỗi trước khi trả lời. Không ai có token đó: hãy thu hồi ${unknown.length > 1 ? 'các token này' : 'nó'} ở danh sách bên dưới rồi tạo token mới.`
      : create.error instanceof SecretNotShown
        ? null
        : create.error instanceof OutcomeUnknown && !tokens
          ? // No list on screen, so no "Kiểm tra lại" either: the list below has its own button.
            'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ token đã được tạo chưa. Danh sách token chưa tải được: khi có mạng, bấm “Thử lại” ở danh sách bên dưới để xem hub đang có gì trước khi tạo lại.'
          : create.isError
            ? errorText(
                readSince(queryClient, tokensQuery.queryKey, create.error, create.submittedAt),
                'Không tạo được token.',
                'token đã được tạo chưa',
                false,
              )
            : null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    create.mutate({ before: tokens ? new Set(tokens.map((token) => token.id)) : null, name: name.trim() })
  }

  return (
    <form onSubmit={submit} className="rounded-2xl border border-border bg-card p-4">
      <h3 className="font-semibold text-base">Tạo token</h3>
      <label htmlFor={id} className="mt-2 block text-sm">
        Tên token
      </label>
      <input
        id={id}
        type="text"
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={60}
        autoComplete="off"
        placeholder="Ví dụ: Máy tính ở nhà"
        className={`mt-1 ${INPUT_CLASS}`}
      />
      <fieldset className="mt-3 flex flex-col gap-2">
        <legend className="mb-1 text-sm">Quyền của token</legend>
        {OFFERED_SCOPES.map(({ scope, text }) => (
          <label key={scope} className={CHOICE_CLASS}>
            <input
              type="checkbox"
              aria-labelledby={`${id}-${scope}`}
              aria-describedby={`${id}-${scope}-text`}
              checked={scopes.includes(scope)}
              onChange={(event) =>
                setScopes(event.target.checked ? [...scopes, scope] : scopes.filter((other) => other !== scope))
              }
              className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
            />
            <span className="min-w-0">
              <span id={`${id}-${scope}`} className="block font-medium text-sm">
                {SCOPE_NAMES[scope]}
              </span>
              <span id={`${id}-${scope}-text`} className="block text-muted-foreground text-sm">
                {text}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <Button
        type="submit"
        className="mt-3 min-h-11 px-4"
        disabled={create.isPending || name.trim() === '' || scopes.length === 0}
      >
        {create.isPending ? 'Đang tạo…' : 'Tạo token'}
      </Button>
      <ErrorAlert message={error} className="mt-3 empty:mt-0" />
    </form>
  )
}

function ActiveToken({ token, onRevoked }: { token: ApiTokenInfo; onRevoked: () => void }) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const revoke = useMutation({
    mutationFn: () =>
      sendChecked(
        () => revokeToken(token.id),
        () => readTokens(queryClient),
        (data) => (data.tokens.find((other) => other.id === token.id)?.revokedAt ? data : undefined),
      ),
    onSuccess: (data) => {
      onRevoked()
      queryClient.setQueryData(tokensQuery.queryKey, data)
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey }),
  })
  const error = revoke.isError
    ? errorText(
        readSince(queryClient, tokensQuery.queryKey, revoke.error, revoke.submittedAt),
        'Không thu hồi được token.',
        'token đã bị thu hồi chưa',
      )
    : null

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-border py-2 pr-2 pl-3 [overflow-wrap:anywhere]">
      {/* The button goes under the text when both do not fit. */}
      <div className="min-w-0 flex-[1_1_10rem]">
        <p className="font-medium text-sm">{token.name}</p>
        <p className="text-muted-foreground text-sm">
          {scopeNames(token)} ·{' '}
          {token.lastUsedAt ? `dùng lần cuối ${formatDateTime(token.lastUsedAt)}` : 'chưa dùng lần nào'}
        </p>
      </div>
      <Button
        variant="outline"
        className="min-h-11 px-3"
        aria-label={`${revoke.isPending ? 'Đang thu hồi' : 'Thu hồi'} ${token.name}`}
        disabled={revoke.isPending}
        focusableWhenDisabled
        onClick={() => setAsking(true)}
      >
        {revoke.isPending ? 'Đang thu hồi…' : 'Thu hồi'}
      </Button>
      {/* The dialog was closed before the answer came. */}
      <ErrorAlert message={asking ? null : error} className="basis-full empty:sr-only" />
      <ConfirmDialog
        open={asking}
        title={`Thu hồi token “${token.name}”?`}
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
        <p>Chương trình đang dùng token này bị từ chối ngay. Không khôi phục lại được; khi cần thì tạo token mới.</p>
      </ConfirmDialog>
    </li>
  )
}
