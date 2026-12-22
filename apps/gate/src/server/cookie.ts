// The access cookie of one page (docs/ARCHITECTURE.md §4.5):
//   __Host-dh=1.<kind>.<cred_version>.<expiry>.<link id or 0>.<HMAC-SHA256 over the fields and the page's slug>
// The slug is signed but not sent: a cookie of another page never verifies here.
import { fromBase64Url, hmacSha256, toBase64Url, verifyHmacSha256 } from '@docs-hub/shared/gate'

export const COOKIE_NAME = '__Host-dh'

const DAY_MS = 24 * 60 * 60 * 1000
export const OWNER_SESSION_MS = 7 * DAY_MS
export const PASSWORD_SESSION_MS = 30 * DAY_MS
/** Also never longer than the link itself. */
export const LINK_SESSION_MAX_MS = 7 * DAY_MS

/** `password` and `link` are also the visibility a cookie of that kind opens. */
export type SessionKind = 'owner' | 'password' | 'link'

export interface Session {
  kind: SessionKind
  credVersion: number
  /** Epoch milliseconds, whole seconds. */
  expiresAt: number
  /** `share_links.id` the cookie was made from; 0 for the other kinds. */
  linkId: number
}

const VALUE_PATTERN =
  /^1\.(owner|password|link)\.([1-9][0-9]{0,9})\.([1-9][0-9]{9})\.(0|[1-9][0-9]{0,14})\.([A-Za-z0-9_-]{43})$/

/** The slug has no `:`, and the prefix keeps this text apart from the other uses of COOKIE_SECRET (client-ip.ts). */
function signedText(slug: string, kind: string, credVersion: string, expiry: string, linkId: string): string {
  return `docs-hub:cookie:v1:${slug}:${kind}:${credVersion}:${expiry}:${linkId}`
}

/** The `Set-Cookie` value that starts `session` on this page. */
export async function createSessionCookie(
  secret: string,
  slug: string,
  session: Session,
  now: number,
): Promise<string> {
  const expiry = Math.floor(session.expiresAt / 1000)
  const fields = [session.kind, String(session.credVersion), String(expiry), String(session.linkId)] as const
  const signature = toBase64Url(await hmacSha256(secret, signedText(slug, ...fields)))
  const maxAge = Math.max(0, expiry - Math.floor(now / 1000))
  const value = `1.${fields.join('.')}.${signature}`
  return `${COOKIE_NAME}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
}

function cookieValue(header: string | null): string | null {
  const prefix = `${COOKIE_NAME}=`
  const values = (header ?? '')
    .split(';')
    // Not trim(): a sibling page can set a cookie named U+2000 + '__Host-dh', which would then count as a second one.
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''))
    .filter((part) => part.startsWith(prefix))
  // A browser keeps one __Host- cookie per name and origin; two mean somebody built the header by hand.
  return values.length === 1 ? (values[0] as string).slice(prefix.length) : null
}

/**
 * The session in the Cookie header when the gate signed it for this page and it has not expired. The caller still
 * has to check it against the page's current rule.
 */
export async function readSession(
  secret: string,
  slug: string,
  cookieHeader: string | null,
  now: number,
): Promise<Session | null> {
  const match = VALUE_PATTERN.exec(cookieValue(cookieHeader) ?? '')
  if (!match) return null
  const [, kind = '', credVersion = '', expiry = '', linkId = '', mac = ''] = match
  const signature = fromBase64Url(mac)
  const text = signedText(slug, kind, credVersion, expiry, linkId)
  if (!signature || !(await verifyHmacSha256(secret, text, signature))) return null
  const expiresAt = Number(expiry) * 1000
  if (expiresAt <= now) return null
  return { kind: kind as SessionKind, credVersion: Number(credVersion), expiresAt, linkId: Number(linkId) }
}
