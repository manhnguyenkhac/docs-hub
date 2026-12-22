import {
  ACCESS_RESETS,
  accessResetOf,
  type CatalogPage,
  type CatalogQuery,
  type CatalogResponse,
  type CommitResponse,
  customerNamesOf,
  exclusionsOf,
  type GitTree,
  GitTreeSchema,
  type HubFetch,
  type HubResponse,
  PAGE_STATUSES,
  PAGE_TYPES,
  type PageMetaResponse,
  PageMetaSchema,
  type Restore,
  type VersionsResponse,
} from '@docs-hub/shared'
import { z } from 'zod'
import { HubToolError, hubError, UsageError, withGivenAway } from './errors.ts'

// Client of the hub API for the CLI and the MCP server, authenticated by an API token of scope `pages:write`.

export const URL_VARIABLE = 'DOCS_HUB_URL'
export const TOKEN_VARIABLE = 'DOCS_HUB_TOKEN'

export interface HubConfig {
  /** Origin of the hub, without a trailing slash. */
  origin: string
  token: string
}

/**
 * Last safety net on everything these tools print: whatever ends up in a message, the token is not shown. Values too
 * short to be a token are left alone, they would only garble the output.
 */
export function tokenHider(env: Record<string, string | undefined>): (output: string) => string {
  const secret = env[TOKEN_VARIABLE]?.trim() ?? ''
  return (output) => (secret.length >= 8 ? output.replaceAll(secret, '[token]') : output)
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The hub address and token from the environment. The messages never repeat a value: the two variables are easily
 * swapped, and then the address would be the token.
 */
export function hubConfigFrom(env: Record<string, string | undefined>): HubConfig {
  const address = env[URL_VARIABLE]?.trim()
  const token = env[TOKEN_VARIABLE]?.trim()
  const missing = [...(address ? [] : [URL_VARIABLE]), ...(token ? [] : [TOKEN_VARIABLE])]
  if (!address || !token) {
    throw new UsageError(
      `Chưa đặt biến môi trường ${missing.join(' và ')}. ${URL_VARIABLE} là địa chỉ hub (https://…), ${TOKEN_VARIABLE} là token tạo trong mục Cài đặt của hub.`,
      [],
      'not_configured',
    )
  }
  const url = URL.canParse(address) ? new URL(address) : null
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))
  if (!url || !secure || url.username || url.password) {
    throw new UsageError(
      `${URL_VARIABLE} không hợp lệ: cần địa chỉ https://… không kèm tài khoản (http:// chỉ dùng được với localhost).`,
      [],
      'not_configured',
    )
  }
  // Also keeps characters out that fetch refuses in a header: its error message would contain the token.
  if (!/^dhp_[\w.~+/=-]+$/.test(token)) {
    throw new UsageError(`${TOKEN_VARIABLE} không đúng dạng: token của hub bắt đầu bằng "dhp_".`, [], 'not_configured')
  }
  return { origin: url.origin, token }
}

const Sha = z.string().regex(/^[0-9a-f]{40}$/)
const DeployStatus = z.enum(['pending', 'live', 'failed']).nullable()

// z.object, not strictObject: a newer hub may answer more fields than this version knows.
const CatalogSchema: z.ZodType<CatalogResponse> = z.object({
  pages: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      type: z.enum(PAGE_TYPES),
      project: z.string(),
      customer: z.string().nullable(),
      status: z.enum(PAGE_STATUSES),
      summary: z.string().nullable(),
      tags: z.array(z.string()),
      appliesTo: z.string().nullable(),
      verifiedAt: z.string().nullable(),
      searchText: z.string(),
      visibility: z.enum(['private', 'password', 'link', 'public', 'gone']),
      deployStatus: DeployStatus,
      updatedAt: z.string(),
    }),
  ),
})

const MetaSchema: z.ZodType<PageMetaResponse> = z.object({
  meta: PageMetaSchema,
  missingExclusions: z.array(z.string()).optional(),
  isListUnknown: z.literal(true).optional(),
  hasCopies: z.literal(true).optional(),
  commit: Sha,
  tree: Sha,
})

const VersionsSchema: z.ZodType<VersionsResponse> = z.object({
  versions: z.array(
    z.object({
      commit: Sha,
      message: z.string(),
      createdAt: z.string(),
      source: z.enum(['hub', 'push', 'import', 'app-build']),
      deployStatus: DeployStatus,
      current: z.boolean(),
    }),
  ),
  nextPage: z.number().int().positive().nullable(),
})

// The version exists whatever else the hub says. An answer about the access that this client does not know yet is not a
// reset that is done, so the owner is told to look (publishPage does the same).
const CommitSchema: z.ZodType<CommitResponse> = z.object({
  commit: Sha,
  accessReset: z.enum(ACCESS_RESETS).optional().catch('pending'),
  keptExclusions: z.array(z.string()).optional().catch(undefined),
})
const ErrorSchema = z.object({ error: z.object({ code: z.string() }) })

const TIMEOUT_MS = 60_000
/** One request may carry a 25 MiB file in base64 over a slow uplink. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000

export class HubClient {
  readonly origin: string
  // Private fields do not show up when the object is logged.
  readonly #token: string
  readonly #signal: AbortSignal | undefined

  constructor(config: HubConfig, signal?: AbortSignal) {
    this.origin = config.origin
    this.#token = config.token
    this.#signal = signal
  }

  /** The page on the hub, for the owner. */
  pageUrl(slug: string): string {
    return `${this.origin}/pages/${slug}`
  }

  /** `fetch` with the token. A redirect is returned as it is: following it could send the token elsewhere. */
  readonly fetch: HubFetch = (path, init) => this.#request(path, init)

  #request(path: string, init: Parameters<HubFetch>[1]): Promise<Response> {
    const timeout = AbortSignal.timeout(init?.body === undefined ? TIMEOUT_MS : UPLOAD_TIMEOUT_MS)
    return fetch(`${this.origin}${path}`, {
      ...init,
      headers: { ...init?.headers, Authorization: `Bearer ${this.#token}` },
      redirect: 'manual',
      signal: this.#signal ? AbortSignal.any([timeout, this.#signal]) : timeout,
    })
  }

  async #send(path: string, init?: Parameters<HubFetch>[1]): Promise<Response> {
    let response: Response
    try {
      response = await this.#request(path, init)
    } catch (error) {
      throw this.#signal?.aborted ? hubError('aborted') : networkError(error)
    }
    if (!response.ok) throw await responseError(response)
    return response
  }

  async #json<T>(path: string, schema: z.ZodType<T>, init?: Parameters<HubFetch>[1]): Promise<T> {
    const response = await this.#send(path, init)
    const result = schema.safeParse(await response.json().catch(() => null))
    if (!result.success) throw hubError('bad_response')
    return result.data
  }

  async pages(filter: CatalogQuery = {}): Promise<CatalogPage[]> {
    const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value !== undefined))
    return (await this.#json(`/api/pages${query.size > 0 ? `?${query}` : ''}`, CatalogSchema)).pages
  }

  /** The row of a page in the catalog; undefined when the hub does not list it (yet, or any more). */
  async listedPage(slug: string): Promise<CatalogPage | undefined> {
    return (await this.pages()).find((page) => page.slug === slug)
  }

  pageMeta(slug: string): Promise<PageMetaResponse> {
    return this.#json(`/api/pages/${slug}/meta`, MetaSchema)
  }

  versions(slug: string, page = 1): Promise<VersionsResponse> {
    return this.#json(`/api/pages/${slug}/versions${page > 1 ? `?page=${page}` : ''}`, VersionsSchema)
  }

  /** Git tree of the page folder at a commit; `siteFilesOf` picks the files of the site out of it. */
  files(slug: string, commit: string): Promise<GitTree> {
    return this.#json(`/api/pages/${slug}/versions/${commit}/files`, GitTreeSchema)
  }

  async blob(sha: string): Promise<Uint8Array> {
    const response = await this.#send(`/api/blobs/${sha}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  /** `asked`: what the owner has said about another customer (D-67) and about the copies of the page's data. */
  async restore(slug: string, commit: string, asked?: Omit<Restore, 'commit'>): Promise<CommitResponse> {
    const request: Restore = { commit, ...asked }
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }
    return this.#json(`/api/pages/${slug}/restore`, CommitSchema, init)
  }
}

/** Only the error's name or system code is used: messages of fetch can repeat what was sent. */
function networkError(error: unknown): HubToolError {
  if (error instanceof Error && error.name === 'TimeoutError') return hubError('timeout')
  const cause = error instanceof Error ? error.cause : undefined
  const code = cause !== null && typeof cause === 'object' && 'code' in cause ? String(cause.code) : ''
  const { message } = hubError('network')
  return new HubToolError('network', /^[A-Z][A-Z0-9_]{2,49}$/.test(code) ? `${message} [${code}]` : message)
}

async function responseError(response: HubResponse): Promise<HubToolError> {
  const json: unknown = await response.json().catch(() => null)
  const body = ErrorSchema.safeParse(json)
  const code = body.success ? body.data.error.code : `http_${response.status}`
  const failure = hubError(code, response.status, [], customerNamesOf(json), exclusionsOf(json))
  return withGivenAway(failure, accessResetOf(json))
}
