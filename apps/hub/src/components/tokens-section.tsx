import { type ApiTokenInfo, formatDateTime, type TokenScope } from '@docs-hub/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { CHOICE_CLASS, INPUT_CLASS } from '@/components/form-styles'
import { Section } from '@/components/screen'
import { SecretOnce } from '@/components/secret-once'
import { Button } from '@/components/ui/button'
import { createToken, errorText, revokeToken, tokensQuery } from '@/lib/api-access'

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

  return (
    <Section id="tokens-heading" title="Token API">
      <p className="text-muted-foreground text-sm">
        Token cho phép một chương trình dùng docs-hub thay bạn. Token không mở được trang cho người khác xem và không
        tạo được token khác.
      </p>
      <div className="mt-4">
        {created === null ? (
          <CreateToken onCreated={setCreated} />
        ) : (
          <SecretOnce
            title="Token đã tạo"
            secret={created}
            warning="Token chỉ hiện một lần này, sau đó không xem lại được. Ai có token đều dùng được các quyền của nó tới khi bạn thu hồi."
            onDone={() => setCreated(null)}
          />
        )}
      </div>

      {tokens.isPending ? (
        <div aria-busy="true" className="mt-4 h-20 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải token…</span>
        </div>
      ) : !tokens.data ? (
        <div className="mt-4">
          <ErrorAlert message={errorText(tokens.error, 'Không tải được danh sách token.')} />
          <Button
            variant="outline"
            className="mt-3 h-11 px-4"
            disabled={tokens.isFetching}
            onClick={() => void tokens.refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : active.length === 0 ? (
        <p className="mt-4 text-muted-foreground text-sm">Không có token nào đang dùng được.</p>
      ) : (
        <ul aria-label="Token đang dùng được" className="mt-4 flex flex-col gap-2">
          {active.map((token) => (
            <ActiveToken key={token.id} token={token} onRevoked={() => setNotice(`Đã thu hồi ${token.name}.`)} />
          ))}
        </ul>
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

function CreateToken({ onCreated }: { onCreated: (token: string) => void }) {
  const id = useId()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<TokenScope[]>([])
  const create = useMutation({
    mutationFn: () => createToken({ name: name.trim(), scopes }),
    onSuccess: ({ token, info }) => {
      onCreated(token)
      queryClient.setQueryData(tokensQuery.queryKey, (data) => data && { tokens: [info, ...data.tokens] })
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    create.mutate()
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
        className="mt-3 h-11 px-4"
        disabled={create.isPending || name.trim() === '' || scopes.length === 0}
      >
        {create.isPending ? 'Đang tạo…' : 'Tạo token'}
      </Button>
      <ErrorAlert
        message={create.isError ? errorText(create.error, 'Không tạo được token.') : null}
        className="mt-3 empty:mt-0"
      />
    </form>
  )
}

function ActiveToken({ token, onRevoked }: { token: ApiTokenInfo; onRevoked: () => void }) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const revoke = useMutation({
    mutationFn: () => revokeToken(token.id),
    onSuccess: (data) => {
      onRevoked()
      queryClient.setQueryData(tokensQuery.queryKey, data)
    },
  })

  return (
    <li className="flex items-center gap-3 rounded-xl border border-border py-2 pr-2 pl-3 [overflow-wrap:anywhere]">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-sm">{token.name}</p>
        <p className="text-muted-foreground text-sm">
          {scopeNames(token)} ·{' '}
          {token.lastUsedAt ? `dùng lần cuối ${formatDateTime(token.lastUsedAt)}` : 'chưa dùng lần nào'}
        </p>
      </div>
      <Button
        variant="outline"
        className="h-11 px-3"
        aria-label={`Thu hồi ${token.name}`}
        onClick={() => setAsking(true)}
      >
        Thu hồi
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Thu hồi token “${token.name}”?`}
        confirmLabel="Thu hồi"
        destructive
        pending={revoke.isPending}
        error={revoke.isError ? errorText(revoke.error, 'Không thu hồi được token.') : null}
        onConfirm={() => revoke.mutate()}
        onClose={() => {
          setAsking(false)
          revoke.reset()
        }}
      >
        <p>Chương trình đang dùng token này bị từ chối ngay. Không khôi phục lại được; khi cần thì tạo token mới.</p>
      </ConfirmDialog>
    </li>
  )
}
