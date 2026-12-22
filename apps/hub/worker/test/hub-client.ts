// Test helper only: requests to the Worker as the signed-in owner, as an API token or as nobody.
import { exports } from 'cloudflare:workers'
import { type ApiTokenScope, apiTokens, type Db, pages } from '@docs-hub/db'
import { generateApiToken, sha256Hex } from '@docs-hub/shared'
import { vi } from 'vitest'
import { type CookieJar, type Handler, signIn, TEST_HUB_ORIGIN } from './auth-flow.ts'
import { createFakeGitHubOAuth } from './fake-github-oauth.ts'

export const worker: Handler = (request) => exports.default.fetch(request)

/** Signs the test owner in; stubs the global `fetch` (undo with vi.unstubAllGlobals). */
export async function signInOwner(): Promise<CookieJar> {
  const github = createFakeGitHubOAuth({ clientId: 'Iv-test-client', clientSecret: 'test-client-secret' })
  vi.stubGlobal('fetch', github.fetch)
  return (await signIn(worker, github.issueCode({ id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu' }))).jar
}

export interface HubRequest {
  method?: string
  jar?: CookieJar
  /** API token, sent as `Authorization: Bearer`. */
  token?: string
  /** Sent as JSON; a string goes as it is. */
  body?: unknown
  headers?: Record<string, string>
}

/** One request without following redirects. Methods other than GET carry the hub's Origin unless `headers` sets it. */
export function hubRequest(path: string, options: HubRequest = {}): Request {
  const { method = 'GET', jar, token, body } = options
  const headers = new Headers(method === 'GET' ? {} : { Origin: TEST_HUB_ORIGIN })
  if (jar) headers.set('Cookie', jar.header())
  if (token !== undefined) headers.set('Authorization', `Bearer ${token}`)
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value)
  const text = body === undefined || typeof body === 'string' ? body : JSON.stringify(body)
  return new Request(`${TEST_HUB_ORIGIN}${path}`, { method, headers, body: text, redirect: 'manual' })
}

export const callHub = (path: string, options?: HubRequest): Promise<Response> => worker(hubRequest(path, options))

export async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

/** Adds an API token row and returns the token. */
export async function issueToken(db: Db, scopes: ApiTokenScope[], fields: { revokedAt?: Date } = {}): Promise<string> {
  const token = generateApiToken()
  await db.insert(apiTokens).values({ name: 'Máy thử', scopes, tokenHash: await sha256Hex(token), ...fields })
  return token
}

/** Adds an invented page to the catalog. */
export async function seedPage(db: Db, slug: string, fields: Partial<typeof pages.$inferInsert> = {}): Promise<void> {
  const page = { slug, title: 'Trang mẫu', type: 'note', project: 'Dự án A', status: 'active' }
  await db.insert(pages).values({ ...page, ...fields })
}
