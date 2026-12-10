import type { CatalogResponse } from '@docs-hub/shared'
import { queryOptions } from '@tanstack/react-query'

// The typed client for the hub API: every component goes through these functions and TanStack Query.

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(`API ${status} ${code}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown }; code?: unknown } | null
    const code = body?.error?.code ?? body?.code
    throw new ApiError(response.status, typeof code === 'string' ? code : `http_${response.status}`)
  }
  return (await response.json()) as T
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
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
 * (D-23), so project and customer names never appear in request URLs, logs or query keys.
 */
export const pagesQuery = queryOptions({
  queryKey: ['pages'],
  queryFn: () => request<CatalogResponse>('/api/pages'),
  staleTime: 30_000,
  // A 4xx will not change on retry (401 sends the owner to sign in); a server or network error gets one retry.
  retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
})

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize'

/** Starts the GitHub sign-in and returns the GitHub URL to open; the callback lands on `/` or `/login?error=`. */
export async function startGitHubSignIn(): Promise<string> {
  const { url } = await postJson<{ url?: unknown }>('/api/auth/sign-in/social', {
    provider: 'github',
    callbackURL: '/',
    errorCallbackURL: '/login',
  })
  if (typeof url !== 'string' || !url.startsWith(`${GITHUB_AUTHORIZE_URL}?`)) throw new ApiError(502, 'bad_sign_in_url')
  return url
}

export async function signOut(): Promise<void> {
  await postJson('/api/auth/sign-out', {})
}
