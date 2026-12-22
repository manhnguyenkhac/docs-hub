import type { z } from 'zod'
import type { GitHubApp } from './app.ts'
import { GitHubApiError, GitHubAppConfigError, gitHubError } from './errors.ts'

// Calls to `/repos/{owner}/{repo}` of the GitHub REST API with one way to fail: every error is a GitHubApiError whose
// message names the documented endpoint and the status, never a path, a body or a header.

export interface ContentRepoName {
  owner: string
  name: string
}

export interface RepoCall {
  /** Sent as JSON; a stream is sent as it is (it must already be JSON). */
  body?: unknown
  accept?: string
  /** Error statuses the caller handles itself; every other one throws. */
  allow?: readonly number[]
}

export interface RepoClient {
  /** `endpoint` is the documented template after `/repos/{owner}/{repo}`, e.g. `GET /git/blobs/{file_sha}`. */
  call(endpoint: string, path: string, options?: RepoCall): Promise<Response>
  /** The same for something that may not exist: null on 404. */
  find(endpoint: string, path: string, options?: RepoCall): Promise<Response | null>
  /** The answer's JSON checked with `schema`. */
  json<T>(endpoint: string, path: string, schema: z.ZodType<T>, options?: RepoCall): Promise<T>
  /** Checks the JSON of an answer already received. */
  parse<T>(endpoint: string, res: Response, schema: z.ZodType<T>): Promise<T>
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function createRepoClient(app: Pick<GitHubApp, 'request'>, repo: ContentRepoName): RepoClient {
  const base = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`
  const named = (endpoint: string) => endpoint.replace(' ', ' /repos/{owner}/{repo}')

  async function call(endpoint: string, path: string, options: RepoCall = {}): Promise<Response> {
    const { body, accept, allow = [] } = options
    const headers = new Headers()
    if (accept) headers.set('accept', accept)
    const init: RequestInit = { method: endpoint.split(' ', 1)[0], headers }
    if (body !== undefined) {
      headers.set('content-type', 'application/json')
      init.body = body instanceof ReadableStream ? body : JSON.stringify(body)
    }
    let res: Response
    try {
      res = await app.request(base + path, init)
    } catch (error) {
      if (error instanceof GitHubApiError || error instanceof GitHubAppConfigError) throw error
      // The network failed, or the stream being sent did.
      throw new GitHubApiError(0, `GitHub ${named(endpoint)} failed: ${(error as Error).name}`)
    }
    if (!res.ok && !allow.includes(res.status)) throw await gitHubError(res, named(endpoint))
    return res
  }

  async function parse<T>(endpoint: string, res: Response, schema: z.ZodType<T>): Promise<T> {
    const parsed = schema.safeParse(parseJson(await res.text()))
    if (!parsed.success) {
      throw new GitHubApiError(res.status, `GitHub ${named(endpoint)} returned an unexpected body`)
    }
    return parsed.data
  }

  return {
    call,
    parse,
    async find(endpoint, path, options) {
      const res = await call(endpoint, path, { ...options, allow: [404] })
      if (res.status !== 404) return res
      await res.body?.cancel()
      return null
    },
    json: async (endpoint, path, schema, options) => parse(endpoint, await call(endpoint, path, options), schema),
  }
}
