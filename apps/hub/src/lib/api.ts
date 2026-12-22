import {
  type AccessReset,
  accessResetOf,
  type CatalogResponse,
  type CustomerNames,
  customerNamesOf,
  exclusionsOf,
  type SiteProblem,
  siteProblemsOf,
} from '@docs-hub/shared'
import { queryOptions } from '@tanstack/react-query'
import { forgetSavedCatalog, withSavedCopy } from './saved-catalog'

// The typed client for the hub API: every component goes through these functions and TanStack Query.

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** What is wrong with the files of the page, for `invalid_site`. */
  readonly problems: readonly SiteProblem[]
  /** The customer before and after the change, for `customer_change_required`. */
  readonly customer: CustomerNames | null
  /** `done`: the hub gave the page away before the request failed (accessResetOf). */
  readonly accessReset: AccessReset | null
  /** New names on `syncExclude` of the page, for `copies_deletion_required`. */
  readonly exclusions: readonly string[]

  constructor(
    status: number,
    code: string,
    problems: readonly SiteProblem[] = [],
    customer: CustomerNames | null = null,
    accessReset: AccessReset | null = null,
    exclusions: readonly string[] = [],
  ) {
    super(`API ${status} ${code}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.problems = problems
    this.customer = customer
    this.accessReset = accessReset
    this.exclusions = exclusions
  }
}

/** Calls the hub API and reads the JSON answer; an error status becomes an ApiError with the API's error code. */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' })
  if (!response.ok) {
    // Signed out: nothing of the catalog stays on this device.
    if (response.status === 401) await forgetSavedCatalog()
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown }; code?: unknown } | null
    const code = body?.error?.code ?? body?.code
    throw new ApiError(
      response.status,
      typeof code === 'string' ? code : `http_${response.status}`,
      siteProblemsOf(body),
      customerNamesOf(body),
      accessResetOf(body),
      exclusionsOf(body),
    )
  }
  return (await response.json()) as T
}

export function sendJson<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

export interface Me {
  name: string
  image: string | null
}

/** The signed-in owner; fails with ApiError 401 when signed out (503 when sign-in is not configured). */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: () => request<Me>('/api/me'),
  retry: false,
  staleTime: 60_000,
})

/**
 * The whole catalog (GET /api/pages). It is loaded once without filters and searched and filtered on the device
 * (D-23), so project and customer names never appear in request URLs, logs or query keys. Without a network the data is
 * the copy saved on this device (`savedAt` is set), which is always stale: the next focus, visit or reconnect replaces it.
 */
export const pagesQuery = queryOptions({
  queryKey: ['pages'],
  queryFn: () => withSavedCopy(() => request<CatalogResponse>('/api/pages')),
  staleTime: (query) => (query.state.data?.savedAt === undefined ? 30_000 : 0),
  // A 4xx will not change on retry (401 sends the owner to sign in); a server or network error gets one retry.
  retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
})

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize'

/**
 * Starts the GitHub sign-in and returns the GitHub URL to open; the callback lands on `next` (the catalog, or a
 * `/go/<slug>` path checked by parseHubGoPath) or on `/login?error=`, which keeps `next` for another try.
 */
export async function startGitHubSignIn(next = '/'): Promise<string> {
  const { url } = await sendJson<{ url?: unknown }>('POST', '/api/auth/sign-in/social', {
    provider: 'github',
    callbackURL: next,
    errorCallbackURL: next === '/' ? '/login' : `/login?${new URLSearchParams({ next })}`,
  })
  if (typeof url !== 'string' || !url.startsWith(`${GITHUB_AUTHORIZE_URL}?`)) throw new ApiError(502, 'bad_sign_in_url')
  return url
}

export async function signOut(): Promise<void> {
  try {
    await sendJson('POST', '/api/auth/sign-out')
  } finally {
    // Also when the answer is lost: the owner asked to leave this device.
    await forgetSavedCatalog()
  }
}
