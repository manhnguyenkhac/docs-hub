// Test and measurement helpers only: never imported by worker/index.ts.
// Key pairs are generated at runtime; no key material is committed.

import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { FetchLike } from '../github/app.ts'
import { base64Encode, base64UrlDecode } from '../lib/base64url.ts'

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const
const decoder = new TextDecoder()
const encoder = new TextEncoder()

export interface TestAppKey {
  privateKeyPem: string
  publicKey: CryptoKey
}

/** A fresh RSA-2048 key pair; the private key is returned as a PKCS#8 PEM. */
export async function generateTestAppKey(): Promise<TestAppKey> {
  const pair = (await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const der = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer
  const body = base64Encode(new Uint8Array(der)).replace(/.{1,64}/g, '$&\n')
  return { privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${body}-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey }
}

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(decoder.decode(base64UrlDecode(part)))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('JWT part is not an object')
  return value as Record<string, unknown>
}

/** Verifies an RS256 JWT and returns its decoded header and payload; throws when it is invalid. */
export async function verifyRs256Jwt(
  jwt: string,
  publicKey: CryptoKey,
): Promise<{ header: Record<string, unknown>; payload: Record<string, unknown> }> {
  const parts = jwt.split('.')
  if (parts.length !== 3) throw new Error('JWT must have three parts')
  const [headerPart = '', payloadPart = '', signaturePart = ''] = parts
  const header = decodeJson(headerPart)
  if (header.alg !== 'RS256') throw new Error('JWT alg is not RS256')
  const ok = await crypto.subtle.verify(
    RS256.name,
    publicKey,
    base64UrlDecode(signaturePart),
    encoder.encode(`${headerPart}.${payloadPart}`),
  )
  if (!ok) throw new Error('JWT signature does not verify')
  return { header, payload: decodeJson(payloadPart) }
}

export interface FakeGitHubApiOptions {
  appId: string
  installationId: string
  publicKey: CryptoKey
  now: () => number
}

export interface RecordedRequest {
  method: string
  url: string
  headers: Record<string, string>
}

export interface FakeGitHubApi {
  /** Pass as GitHubAppOptions.fetch. */
  fetch: FetchLike
  readonly mintCount: number
  readonly requests: RecordedRequest[]
  /** Every token minted so far stops working (GitHub answers 401). */
  revokeAllTokens(): void
  /** The next mint answers `status` instead of 201. */
  failNextMint(status: number): void
  /** The next mint answers 201 with a body that is not a valid token response. */
  respondWithMalformedToken(): void
}

/**
 * In-process fake of the GitHub REST endpoints the client uses. It verifies app JWTs like
 * GitHub does (RS256, iss, exp at most 10 minutes ahead) and issues `ghs_fake_<n>` tokens.
 */
export function createFakeGitHubApi(options: FakeGitHubApiOptions): FakeGitHubApi {
  const { appId, installationId, publicKey, now } = options
  const tokens = new Map<string, { expiresAt: number; revoked: boolean }>()
  const requests: RecordedRequest[] = []
  let mintCount = 0
  let nextMintStatus: number | undefined
  let nextMintMalformed = false

  const app = new Hono()

  app.use(async (c, next) => {
    requests.push({ method: c.req.method, url: c.req.url, headers: Object.fromEntries(c.req.raw.headers) })
    if (!c.req.header('user-agent')) return c.json({ message: 'Request forbidden by administrative rules.' }, 403)
    await next()
  })

  app.post('/app/installations/:id/access_tokens', async (c) => {
    const jwt = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1]
    if (!jwt) return c.json({ message: 'A JSON web token could not be decoded' }, 401)
    try {
      const { payload } = await verifyRs256Jwt(jwt, publicKey)
      const nowS = Math.floor(now() / 1000)
      const exp = Number(payload.exp)
      if (payload.iss !== appId || !(exp > nowS) || exp > nowS + 600) throw new Error('bad claims')
    } catch {
      return c.json({ message: 'A JSON web token could not be decoded' }, 401)
    }
    if (c.req.param('id') !== installationId) return c.json({ message: 'Not Found' }, 404)
    if (nextMintStatus !== undefined) {
      const status = nextMintStatus
      nextMintStatus = undefined
      return c.json({ message: 'failure' }, status as ContentfulStatusCode)
    }
    if (nextMintMalformed) {
      nextMintMalformed = false
      return c.json({ token: 42, expires_at: 'tomorrow' }, 201)
    }
    mintCount += 1
    const token = `ghs_fake_${mintCount}`
    const expiresAt = now() + 3_600_000
    tokens.set(token, { expiresAt, revoked: false })
    return c.json(
      {
        token,
        expires_at: new Date(expiresAt).toISOString(),
        permissions: { contents: 'write', metadata: 'read' },
        repository_selection: 'selected',
      },
      201,
    )
  })

  app.get('/repos/:owner/:repo/git/ref/heads/:branch', (c) => {
    const token = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1]
    const entry = token ? tokens.get(token) : undefined
    if (!entry || entry.revoked || now() >= entry.expiresAt) return c.json({ message: 'Bad credentials' }, 401)
    return c.json({
      ref: `refs/heads/${c.req.param('branch')}`,
      object: { sha: 'a'.repeat(40), type: 'commit' },
    })
  })

  app.post('/repos/:owner/:repo/git/blobs', async (c) => {
    const token = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1]
    const entry = token ? tokens.get(token) : undefined
    if (!entry || entry.revoked || now() >= entry.expiresAt) return c.json({ message: 'Bad credentials' }, 401)
    const body = await c.req.text()
    return c.json({ sha: 'b'.repeat(40), size: body.length }, 201)
  })

  return {
    fetch: async (url, init) => app.fetch(new Request(url, init)),
    get mintCount() {
      return mintCount
    },
    requests,
    revokeAllTokens() {
      for (const entry of tokens.values()) entry.revoked = true
    },
    failNextMint(status) {
      nextMintStatus = status
    },
    respondWithMalformedToken() {
      nextMintMalformed = true
    },
  }
}
