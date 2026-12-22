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

export const tokensQuery = queryOptions({
  queryKey: ['tokens'],
  queryFn: () => request<ApiTokensResponse>('/api/tokens'),
  retry,
})

export const createToken = (body: CreateApiToken) => sendJson<ApiTokenCreated>('POST', '/api/tokens', body)

export const revokeToken = (id: number) => sendJson<ApiTokensResponse>('DELETE', `/api/tokens/${id}`)

/** Ends every other hub session and every access cookie of every page. */
export const signOutDevices = () => sendJson<{ ok: true }>('POST', '/api/devices/sign-out')

const ERROR_TEXT: Record<string, string> = {
  unauthorized: 'Phiên đăng nhập đã hết hạn. Tải lại trang để đăng nhập lại.',
  gate_not_configured: 'Máy chủ chưa được cấu hình phần quyền truy cập.',
  page_not_found: 'Trang này không còn trong danh mục.',
  page_gone: 'Trang đã được gỡ. Đặt trang trở lại trước.',
  not_gone: 'Trang này không ở trạng thái đã gỡ.',
  password_required: 'Trang chưa có mật khẩu. Đặt mật khẩu trước.',
  visibility_not_link: 'Trang không còn ở mức Link chia sẻ.',
  link_not_found: 'Link này không còn.',
  token_not_found: 'Token này không còn.',
}

/** Vietnamese text for a failed request; `fallback` says what did not work. */
export function errorText(error: unknown, fallback: string): string {
  // fetch rejects with a TypeError when there is no network.
  if (error instanceof TypeError) return 'Không có kết nối mạng. Kiểm tra mạng rồi thử lại.'
  return (error instanceof ApiError && ERROR_TEXT[error.code]) || `${fallback} Vui lòng thử lại.`
}
