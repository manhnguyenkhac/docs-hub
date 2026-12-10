import { z } from 'zod'
import type { KvCache } from '../lib/kv-cache.ts'
import { deriveSealKey, seal, unseal } from '../lib/seal.ts'
import { createAppJwt, decodeAppPrivateKeyPem, importAppPrivateKey } from './app-jwt.ts'
import { GitHubApiError } from './errors.ts'

// GitHub App client for the hub Worker (D-09, D-44). Installation tokens are looked up in
// isolate memory, then in the KvCache (D1 kv_cache, sealed with AES-GCM), then minted.

export const GITHUB_API_ORIGIN = 'https://api.github.com'
export const GITHUB_API_VERSION = '2026-03-10'
export const GITHUB_USER_AGENT = 'docs-hub'
/** Tokens are refreshed this long before GitHub's expires_at (tokens live 1 hour). */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000
const SEAL_INFO = 'github-installation-token'
const MINT_ENDPOINT = 'POST /app/installations/{installation_id}/access_tokens'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface CachedInstallationToken {
  token: string
  /** GitHub's expires_at, epoch ms. */
  expiresAt: number
}

/** Per-isolate state: the imported keys and the memory copy of the token. */
export interface GitHubAppState {
  signingKey?: CryptoKey
  sealKey?: CryptoKey
  token?: CachedInstallationToken
}

export interface GitHubAppOptions {
  appId: string
  installationId: string
  privateKeyPem: string
  cache: KvCache
  fetch?: FetchLike
  now?: () => number
  state?: GitHubAppState
}

export interface GitHubApp {
  installationToken(): Promise<string>
  /** Calls the GitHub REST API at `path` (must start with a single `/`) as the installation. */
  request(path: string, init?: RequestInit): Promise<Response>
}

const CachedTokenSchema = z.object({ token: z.string().min(1), expiresAt: z.number().int() })
const MintResponseSchema = z.object({ token: z.string().min(1), expires_at: z.iso.datetime({ offset: true }) })

export function installationTokenCacheKey(appId: string, installationId: string): string {
  return `github:installation-token:${appId}:${installationId}`
}

/**
 * Resolves `path` on the API origin. Dot segments (`.`, `..`, or any percent-encoded dot) are
 * rejected because the URL parser would resolve them into another endpoint, e.g. another repo
 * of the installation. Callers must `encodeURIComponent` every segment built from user data.
 */
function apiUrl(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new TypeError('GitHub API path must start with a single "/"')
  }
  const pathname = path.split(/[?#]/, 1)[0] ?? ''
  if (pathname.split('/').some((segment) => segment === '.' || segment === '..' || /%2e/i.test(segment))) {
    throw new TypeError('GitHub API path must not contain dot segments')
  }
  const url = new URL(path, GITHUB_API_ORIGIN)
  if (url.origin !== GITHUB_API_ORIGIN) throw new TypeError('GitHub API path must stay on the API origin')
  return url.href
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function createGitHubApp(options: GitHubAppOptions): GitHubApp {
  const { appId, installationId, privateKeyPem, cache } = options
  // A bare global fetch stored on an object throws "Illegal invocation" in Workers.
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init))
  const now = options.now ?? (() => Date.now())
  const state = options.state ?? {}
  const cacheKey = installationTokenCacheKey(appId, installationId)

  const isFresh = (token: CachedInstallationToken | undefined, at: number): token is CachedInstallationToken =>
    token !== undefined && at < token.expiresAt - TOKEN_REFRESH_MARGIN_MS

  async function sealKey(): Promise<CryptoKey> {
    // Cache the resolved key, never a promise (Workers forbid sharing I/O objects across requests).
    state.sealKey ??= await deriveSealKey(decodeAppPrivateKeyPem(privateKeyPem), SEAL_INFO)
    return state.sealKey
  }

  async function readCache(at: number): Promise<CachedInstallationToken | undefined> {
    let raw: string | null
    try {
      raw = await cache.get(cacheKey)
    } catch {
      console.warn('GitHub token cache read failed; minting a new token')
      return undefined
    }
    if (raw === null) return undefined
    const plaintext = await unseal(await sealKey(), raw, cacheKey)
    if (plaintext === null) return undefined
    const parsed = CachedTokenSchema.safeParse(parseJson(plaintext))
    return parsed.success && isFresh(parsed.data, at) ? parsed.data : undefined
  }

  async function writeCache(token: CachedInstallationToken): Promise<void> {
    try {
      await cache.put(
        cacheKey,
        await seal(await sealKey(), JSON.stringify(token), cacheKey),
        token.expiresAt - TOKEN_REFRESH_MARGIN_MS,
      )
    } catch {
      console.warn('GitHub token cache write failed')
    }
  }

  async function forgetToken(): Promise<void> {
    state.token = undefined
    try {
      await cache.delete(cacheKey)
    } catch {
      console.warn('GitHub token cache delete failed')
    }
  }

  async function mint(): Promise<string> {
    state.signingKey ??= await importAppPrivateKey(privateKeyPem)
    const jwt = await createAppJwt(appId, state.signingKey, now())
    const res = await doFetch(
      `${GITHUB_API_ORIGIN}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${jwt}`,
          accept: 'application/vnd.github+json',
          'user-agent': GITHUB_USER_AGENT,
          'x-github-api-version': GITHUB_API_VERSION,
        },
      },
    )
    if (res.status !== 201) {
      await res.body?.cancel()
      throw new GitHubApiError(res.status, `GitHub ${MINT_ENDPOINT} returned ${res.status}`)
    }
    const parsed = MintResponseSchema.safeParse(parseJson(await res.text()))
    if (!parsed.success) {
      throw new GitHubApiError(res.status, `GitHub ${MINT_ENDPOINT} returned an unexpected body`)
    }
    const token = { token: parsed.data.token, expiresAt: Date.parse(parsed.data.expires_at) }
    state.token = token
    if (isFresh(token, now())) await writeCache(token)
    return token.token
  }

  async function installationToken(): Promise<string> {
    const at = now()
    if (isFresh(state.token, at)) return state.token.token
    const cached = await readCache(at)
    if (cached) {
      state.token = cached
      return cached.token
    }
    // No single-flight: awaiting another request's in-flight promise is unsafe in Workers,
    // and two concurrent cold mints are harmless.
    return mint()
  }

  async function send(url: string, init: RequestInit, token: string): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${token}`)
    headers.set('user-agent', GITHUB_USER_AGENT)
    headers.set('x-github-api-version', GITHUB_API_VERSION)
    if (!headers.has('accept')) headers.set('accept', 'application/vnd.github+json')
    // Never follow redirects with the token attached: a 3xx goes back to the caller, which
    // fetches a cross-origin Location (e.g. an archive download) without the token.
    return doFetch(url, { ...init, headers, redirect: 'manual' })
  }

  return {
    installationToken,
    async request(path, init = {}) {
      const url = apiUrl(path)
      const res = await send(url, init, await installationToken())
      if (res.status !== 401) return res
      // The token was revoked or expired early: forget it everywhere, then retry once.
      await forgetToken()
      if (init.body instanceof ReadableStream) return res
      await res.body?.cancel()
      // Mint directly: if the cache delete failed, the cache would hand back the revoked token.
      return send(url, init, await mint())
    },
  }
}
