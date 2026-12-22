// /<any path>?k=<token> on a `link` page: trades the token for a cookie and takes it out of the address bar.
import { SHARE_TOKEN_PARAM, SHARE_TOKEN_PATTERN, sha256Hex } from '@docs-hub/shared/gate'
import { createSessionCookie, LINK_SESSION_MAX_MS } from './cookie.ts'
import { redirect } from './responses.ts'
import { countShareLinkUse, findShareLink } from './store.ts'
import { runLater, type Visit } from './visit.ts'

/** The share token in the URL, or null. Pages may use a parameter `k` of their own, so it has to look like a token. */
export function shareTokenOf(request: Request, url: URL): string | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const token = url.searchParams.get(SHARE_TOKEN_PARAM)
  return token !== null && SHARE_TOKEN_PATTERN.test(token) ? token : null
}

/** The same address without the token. Absolute: a path like `//host/` alone would lead to another site. */
function withoutToken(url: URL): string {
  const rest = url.search
    .slice(1)
    .split('&')
    .filter((part) => !new URLSearchParams(part).has(SHARE_TOKEN_PARAM))
    .join('&')
  return `${url.origin}${url.pathname}${rest === '' ? '' : `?${rest}`}`
}

/** The redirect that opens the page, or null when neither the token nor a cookie lets this visitor in. */
export async function openShareLink(visit: Visit, token: string): Promise<Response | null> {
  const { request, url, config, db, slug, rule, session, now } = visit
  const target = withoutToken(url)
  // The owner trying out a link keeps the owner cookie.
  if (session?.kind === 'owner') return redirect(302, target)

  const link = await findShareLink(db, slug, 'token_hash', await sha256Hex(token), now)
  if (!link) return session ? redirect(302, target) : null
  if (request.method === 'GET') runLater(visit, 'share link count', () => countShareLinkUse(db, link.id, now))
  const cookie = await createSessionCookie(
    config.cookieSecret,
    slug,
    {
      kind: 'link',
      credVersion: rule.credVersion,
      expiresAt: Math.min(link.expiresAt, now + LINK_SESSION_MAX_MS),
      linkId: link.id,
    },
    now,
  )
  return redirect(302, target, cookie)
}
