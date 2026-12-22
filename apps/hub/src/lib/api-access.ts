import type {
  ApiTokenCreated,
  ApiTokensResponse,
  CreateApiToken,
  CreateShareLink,
  PageAccess,
  PasswordCreated,
  SetPassword,
  SetVisibility,
  ShareLinkCreated,
} from '@docs-hub/shared'
import { type QueryClient, queryOptions } from '@tanstack/react-query'
import { ApiError, pagesQuery, request, sendJson } from './api'

// The typed client of the access API and the API tokens (contracts in @docs-hub/shared access.ts and tokens.ts).

const pagePath = (slug: string) => `/api/pages/${encodeURIComponent(slug)}`
const retry = (failures: number, error: Error) => failures < 1 && !(error instanceof ApiError && error.status < 500)

export const accessQuery = (slug: string) =>
  queryOptions({
    queryKey: ['pages', slug, 'access'],
    queryFn: () => request<PageAccess>(`${pagePath(slug)}/access`),
    retry,
  })

export const setVisibility = (slug: string, visibility: SetVisibility['visibility']) =>
  sendJson<PageAccess>('PUT', `${pagePath(slug)}/access`, { visibility })

export const setPassword = (slug: string, body: SetPassword) =>
  sendJson<PasswordCreated>('POST', `${pagePath(slug)}/access/password`, body)

export const createShareLink = (slug: string, body: CreateShareLink) =>
  sendJson<ShareLinkCreated>('POST', `${pagePath(slug)}/links`, body)

export const revokeShareLink = (slug: string, id: number) =>
  sendJson<PageAccess>('DELETE', `${pagePath(slug)}/links/${id}`)

export const takeDown = (slug: string) => sendJson<PageAccess>('POST', `${pagePath(slug)}/take-down`)

export const putBack = (slug: string) => sendJson<PageAccess>('POST', `${pagePath(slug)}/put-back`)

/** Shows `access` at once and reloads the catalog, whose cards carry the access level. */
export function storeAccess(queryClient: QueryClient, access: PageAccess): void {
  queryClient.setQueryData(accessQuery(access.slug).queryKey, access)
  void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
}

/** After a failed change the access rule on screen may be out of date, or changed after all: read it and the catalog again. */
export function refreshAccess(queryClient: QueryClient, slug: string): void {
  void queryClient.invalidateQueries({ queryKey: accessQuery(slug).queryKey, exact: true })
  void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
}

/**
 * Reads a query again from the hub and shows the answer. A read already on its way (a refetch on focus) may have left
 * before the change: it is cancelled, not joined.
 */
export async function readNow<T>(
  queryClient: QueryClient,
  options: { queryKey: readonly unknown[] } & object,
): Promise<T> {
  await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true })
  return queryClient.fetchQuery({ ...options, staleTime: 0 } as never) as Promise<T>
}

/** The access rule as the hub has it now; it also goes on screen. */
export const readAccess = (queryClient: QueryClient, slug: string) =>
  readNow<PageAccess>(queryClient, accessQuery(slug))

/** The device says it has no network: a request would not leave it. */
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

/** A change that was not sent, because the device had no network. */
export class NotSent extends Error {
  constructor() {
    super('Not sent: the device is offline')
    this.name = 'NotSent'
  }
}

/** Sends only with a network, so that an offline device can say that nothing was sent instead of "not known". */
export function whenOnline<T>(send: () => Promise<T>): Promise<T> {
  return isOffline() ? Promise.reject(new NotSent()) : send()
}

/**
 * Whether a change may have been made although its request failed: there was no answer, one that could not be read,
 * or the hub failed while making it. A refusal of the hub (4xx, or the gate not configured) changed nothing, and so
 * did a request that was never sent.
 */
export function answerLost(error: unknown): boolean {
  if (error instanceof NotSent) return false
  if (!(error instanceof ApiError)) return true
  return error.status >= 500 && error.code !== 'gate_not_configured'
}

/** The answer of a change was lost, and the state read afterwards did not show the change. */
export class OutcomeUnknown extends Error {
  /** The state was read again after the loss, so the screen shows what the hub has now. */
  readonly checked: boolean

  constructor(checked: boolean, cause: unknown) {
    super('The outcome of the change is not known', { cause })
    this.name = 'OutcomeUnknown'
    this.checked = checked
  }
}

/** An outcome that could not be checked, but the state it is about was read again since: the screen shows it now. */
export class OutcomeShown extends OutcomeUnknown {
  constructor(cause: unknown) {
    super(true, cause)
    this.name = 'OutcomeShown'
  }
}

/**
 * The error to show for a change sent at `sentAt`: one whose outcome could not be checked no longer says so (nor
 * points to "Kiểm tra lại") once the state it is about was read without error after it was sent.
 */
export function readSince(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  error: unknown,
  sentAt: number,
): unknown {
  if (!(error instanceof OutcomeUnknown) || error.checked) return error
  const state = queryClient.getQueryState(queryKey)
  return state?.status === 'success' && state.dataUpdatedAt > sentAt ? new OutcomeShown(error.cause) : error
}

/**
 * A password, share link or token was made, but its answer, the only one that carries it, was lost: nobody knows it.
 * `ids` are the new links or tokens (none for a password).
 */
export class SecretNotShown extends Error {
  readonly ids: readonly number[]

  constructor(ids: readonly number[], cause: unknown) {
    super('A secret was made but never shown', { cause })
    this.name = 'SecretNotShown'
    this.ids = ids
  }
}

/**
 * Sends a change. When its answer is lost, reads the state again: the change counts as made when `made` finds it there
 * (and returns what the answer would have said); otherwise it fails with OutcomeUnknown.
 */
export async function sendChecked<T, S>(
  send: () => Promise<T>,
  read: () => Promise<S>,
  made: (state: S) => T | undefined,
): Promise<T> {
  try {
    return await whenOnline(send)
  } catch (error) {
    if (!answerLost(error)) throw error
    const state = await read().catch(() => undefined)
    if (state === undefined) throw new OutcomeUnknown(false, error)
    const result = made(state)
    if (result === undefined) throw new OutcomeUnknown(true, error)
    return result
  }
}

/**
 * Sends the request that makes a secret. When its answer is lost, reads the list again: what `madeSince` finds in it
 * was made by this request, and fails with SecretNotShown; nothing new fails with OutcomeUnknown, and so does a list
 * that cannot tell (null).
 */
export async function sendSecret<T, S>(
  send: () => Promise<T>,
  read: () => Promise<S>,
  madeSince: (state: S) => number[] | null,
): Promise<T> {
  try {
    return await whenOnline(send)
  } catch (error) {
    if (!answerLost(error)) throw error
    const state = await read().catch(() => undefined)
    if (state === undefined) throw new OutcomeUnknown(false, error)
    const made = madeSince(state)
    if (made === null) throw new OutcomeUnknown(false, error)
    throw made.length > 0 ? new SecretNotShown(made, error) : new OutcomeUnknown(true, error)
  }
}

export const tokensQuery = queryOptions({
  queryKey: ['tokens'],
  queryFn: () => request<ApiTokensResponse>('/api/tokens'),
  retry,
})

/** The API tokens as the hub has them now; they also go on screen. */
export const readTokens = (queryClient: QueryClient) => readNow<ApiTokensResponse>(queryClient, tokensQuery)

export const createToken = (body: CreateApiToken) => sendJson<ApiTokenCreated>('POST', '/api/tokens', body)

export const revokeToken = (id: number) => sendJson<ApiTokensResponse>('DELETE', `/api/tokens/${id}`)

/** Ends every other hub session and every access cookie of every page. */
export const signOutDevices = () => sendJson<{ ok: true }>('POST', '/api/devices/sign-out')

const ERROR_TEXT: Record<string, string> = {
  unauthorized: 'Phiên đăng nhập đã hết hạn. Mở lại docs-hub để đăng nhập lại.',
  gate_not_configured: 'Máy chủ chưa được cấu hình phần quyền truy cập.',
  page_not_found: 'Trang này không còn trong danh mục.',
  page_gone: 'Trang đã được gỡ. Đặt trang trở lại trước.',
  not_gone: 'Trang này không ở trạng thái đã gỡ.',
  password_required: 'Trang chưa có mật khẩu. Đặt mật khẩu trước.',
  visibility_not_link: 'Trang không còn ở mức Link chia sẻ.',
  link_not_found: 'Link này không còn.',
  token_not_found: 'Token này không còn.',
}

const LOST = 'Mất kết nối hoặc hub gặp lỗi trước khi trả lời'
export const NOT_SENT_TEXT = 'Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.'
/** The button of a section whose state could not be read again after a change. */
export const CHECK_AGAIN = 'Kiểm tra lại'

/**
 * Vietnamese text for a failed request; `fallback` says what did not work, `question` what is not known when the answer
 * was lost ("mức truy cập đã đổi chưa"). `retrySafe` is false for a request that makes something: a dropped request can
 * still be carried out after the check.
 */
export function errorText(
  error: unknown,
  fallback: string,
  question = 'thay đổi đã được thực hiện chưa',
  retrySafe = true,
): string {
  if (error instanceof OutcomeShown) {
    return `${LOST} nên không rõ ${question}. Hub đã được đọc lại sau đó: xem mục này trước khi thử lại.`
  }
  if (error instanceof OutcomeUnknown) {
    return error.checked
      ? `${LOST} nên không rõ ${question}. Lúc kiểm tra lại, hub chưa có thay đổi này${retrySafe ? ' nên bạn có thể thử lại' : ''}.`
      : `${LOST} nên không rõ ${question}. Chưa kiểm tra lại được với hub: khi có mạng, bấm “${CHECK_AGAIN}” để xem hub đang có gì trước khi thử lại.`
  }
  if (error instanceof NotSent) return NOT_SENT_TEXT
  // fetch rejects with a TypeError when there is no network.
  if (error instanceof TypeError) return 'Không có kết nối mạng. Kiểm tra mạng rồi thử lại.'
  return (error instanceof ApiError && ERROR_TEXT[error.code]) || `${fallback} Vui lòng thử lại.`
}
