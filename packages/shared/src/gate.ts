// What the hub issues and the gate verifies (docs/ARCHITECTURE.md §4.5, D-20): owner grants, page passwords and share
// tokens. No imports, so the gate can load `@docs-hub/shared/gate` without zod. WebCrypto only (Workers, browsers,
// Node ≥ 22). Never log an input or a result of these functions.

export type Bytes = Uint8Array<ArrayBuffer>

/**
 * kv_cache key prefix (+ slug) of the page's reset marker: a whole number as text, above 0 and larger after every reset.
 * Never expires: a device can come back with the data of the earlier page after years (`reset` in sync-protocol.ts).
 */
export const SYNC_RESET_PREFIX = 'sync:reset:'

// --- Encoding helpers ---

const encoder = new TextEncoder()
const HEX_BYTE = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

export function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += HEX_BYTE[byte]
  return hex
}

/** base64url without padding. Meant for short values (keys, hashes, tokens), not for files. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Decodes canonical, unpadded base64url; anything else is null. */
export function fromBase64Url(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  // Two spellings of one value (unused trailing bits) would make "the same" signature compare unequal elsewhere.
  return toBase64Url(bytes) === text ? bytes : null
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length))
}

/** SHA-256 of `text` as lowercase hex: how share and API tokens are stored. */
export async function sha256Hex(text: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))))
}

async function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  // An empty secret would sign with a key anyone can guess.
  if (secret.length < MIN_SECRET_LENGTH) throw new TypeError('HMAC secret is too short')
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

/** Shortest accepted GRANT_SECRET, COOKIE_SECRET and PASSWORD_PEPPER (`openssl rand -hex 32` gives 64). */
export const MIN_SECRET_LENGTH = 32

export async function hmacSha256(secret: string, data: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), encoder.encode(data)))
}

/** Constant-time check of an HMAC-SHA256 signature (`crypto.subtle.verify`). */
export async function verifyHmacSha256(secret: string, data: string, signature: Bytes): Promise<boolean> {
  return crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), signature, encoder.encode(data))
}

/** Constant-time comparison; only the length may leak. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index++) difference |= (a[index] as number) ^ (b[index] as number)
  return difference === 0
}

// --- Paths between hub and gate ---

/** Hub route that checks the owner's session and answers with a grant: `${HUB_URL}/go/<slug>?to=<path>`. */
export const HUB_GO_PATH = '/go'
/** Gate endpoint that takes the grant: `https://<slug>.<pages host>/__hub/grant?t=<grant>&to=<path>`. */
export const GATE_GRANT_PATH = '/__hub/grant'
/** Gate endpoint the password form posts to. */
export const GATE_LOGIN_PATH = '/__hub/login'
/** Query parameter with the path to open after the grant (a pathname, never a query: `?k=` carries a share token). */
export const RETURN_PATH_PARAM = 'to'
/** Query parameter with the share token of a `link` page. */
export const SHARE_TOKEN_PARAM = 'k'

const MAX_RETURN_PATH = 500

/**
 * The pathname to go back to, or `/` when `value` is missing or could leave the page (another origin, a hub endpoint).
 * Both sides call it: the gate must not trust what comes back in the URL.
 */
export function safeReturnPath(value: string | null | undefined): string {
  if (!value || value.length > MAX_RETURN_PATH || !value.startsWith('/')) return '/'
  let url: URL
  try {
    url = new URL(value, 'https://page.invalid')
  } catch {
    return '/'
  }
  // Checked after parsing: `/..//host`, `/\host` and tabs only turn into `//host` there.
  const { pathname } = url
  if (url.origin !== 'https://page.invalid' || pathname.startsWith('//')) return '/'
  return /^\/__hub(?:\/|$)/i.test(pathname) ? '/' : pathname
}

// --- Owner grant: JWT HS256, audience = slug, 60 s, single use ---

export const GRANT_TTL_S = 60
/** Clock difference tolerated between the hub and the gate (both run on Cloudflare). */
const GRANT_SKEW_S = 5
const GRANT_ISSUER = 'docs-hub'
const GRANT_HEADER = toBase64Url(encoder.encode('{"alg":"HS256","typ":"JWT"}'))
const JTI_PATTERN = /^[A-Za-z0-9_-]{22}$/
const MAX_GRANT_LENGTH = 1000

export interface VerifiedGrant {
  /** Single-use id: the gate stores it in `used_grants` until `expiresAt`. */
  jti: string
  /** When the hub signed it, epoch seconds. */
  issuedAt: number
  /** Epoch milliseconds. */
  expiresAt: number
}

export async function signGrant(secret: string, slug: string, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000)
  const payload = { iss: GRANT_ISSUER, aud: slug, iat, exp: iat + GRANT_TTL_S, jti: toBase64Url(randomBytes(16)) }
  const data = `${GRANT_HEADER}.${toBase64Url(encoder.encode(JSON.stringify(payload)))}`
  return `${data}.${toBase64Url(await hmacSha256(secret, data))}`
}

/** The grant when it is genuine, for `slug` and still valid; null otherwise. The caller must still burn the `jti`. */
export async function verifyGrant(
  secret: string,
  token: string,
  slug: string,
  nowMs: number,
): Promise<VerifiedGrant | null> {
  if (token.length > MAX_GRANT_LENGTH) return null
  const [header, body, mac, ...rest] = token.split('.')
  // Comparing the whole header rules out every other `alg`.
  if (header !== GRANT_HEADER || body === undefined || mac === undefined || rest.length > 0) return null
  const signature = fromBase64Url(mac)
  if (!signature || !(await verifyHmacSha256(secret, `${header}.${body}`, signature))) return null
  const bytes = fromBase64Url(body)
  if (!bytes) return null
  let claims: unknown
  try {
    claims = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
  const { iss, aud, iat, exp, jti } = (claims ?? {}) as Record<string, unknown>
  if (iss !== GRANT_ISSUER || aud !== slug || typeof jti !== 'string' || !JTI_PATTERN.test(jti)) return null
  if (typeof iat !== 'number' || typeof exp !== 'number' || exp - iat > GRANT_TTL_S) return null
  const now = nowMs / 1000
  if (now >= exp || iat > now + GRANT_SKEW_S) return null
  return { jti, issuedAt: iat, expiresAt: exp * 1000 }
}

// --- Page passwords ---

export const MIN_PASSWORD_LENGTH = 12
export const MAX_PASSWORD_LENGTH = 200
/** 10 ms CPU per request rules out more; generated passwords carry 60 random bits (D-14, D-20, measured in T3.7). */
export const PASSWORD_ITERATIONS = 10_000
const MAX_PASSWORD_ITERATIONS = 100_000
const PASSWORD_SCHEME = 'pbkdf2-sha256'
const SALT_BYTES = 16
/** 32 characters that are hard to confuse (no `l`, `o`, `0`, `1`), so one random byte maps to one without bias. */
const PASSWORD_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'

/** A random page password `xxxx-xxxx-xxxx` (60 bits). */
export function generatePassword(): string {
  const characters = Array.from(randomBytes(12), (byte) => PASSWORD_ALPHABET[byte & 31]).join('')
  return `${characters.slice(0, 4)}-${characters.slice(4, 8)}-${characters.slice(8)}`
}

/** What `page_access.password_hash` and `password_salt` hold. */
export interface PasswordRecord {
  /** `pbkdf2-sha256$<iterations>$<base64url of 32 bytes>`. */
  hash: string
  /** base64url of 16 random bytes. */
  salt: string
}

async function derivePassword(password: string, pepper: string, salt: Bytes, iterations: number): Promise<Bytes> {
  // NFC: the same Vietnamese password typed on another keyboard must give the same bytes.
  const peppered = await hmacSha256(pepper, password.normalize('NFC'))
  const key = await crypto.subtle.importKey('raw', peppered, 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
}

export async function hashPassword(
  password: string,
  pepper: string,
  iterations: number = PASSWORD_ITERATIONS,
): Promise<PasswordRecord> {
  const salt = randomBytes(SALT_BYTES)
  const derived = await derivePassword(password, pepper, salt, iterations)
  return { hash: `${PASSWORD_SCHEME}$${iterations}$${toBase64Url(derived)}`, salt: toBase64Url(salt) }
}

/** True when `password` matches; a malformed record never matches. */
export async function verifyPassword(password: string, pepper: string, record: PasswordRecord): Promise<boolean> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return false
  const [scheme, rounds, expected, ...rest] = record.hash.split('$')
  if (scheme !== PASSWORD_SCHEME || rounds === undefined || expected === undefined || rest.length > 0) return false
  const iterations = /^[1-9]\d{0,5}$/.test(rounds) ? Number(rounds) : 0
  const salt = fromBase64Url(record.salt)
  const hash = fromBase64Url(expected)
  if (iterations === 0 || iterations > MAX_PASSWORD_ITERATIONS || salt?.length !== SALT_BYTES || hash?.length !== 32) {
    return false
  }
  return equalBytes(await derivePassword(password, pepper, salt, iterations), hash)
}

// --- Random tokens: only their SHA-256 (sha256Hex) is stored ---

/** 32 random bytes in base64url. */
export const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
/** API tokens carry a prefix so secret scanners and people recognise them. */
export const API_TOKEN_PATTERN = /^dhp_[A-Za-z0-9_-]{43}$/

export function generateShareToken(): string {
  return toBase64Url(randomBytes(32))
}

export function generateApiToken(): string {
  return `dhp_${toBase64Url(randomBytes(32))}`
}
