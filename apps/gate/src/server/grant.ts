// GET /__hub/grant?t=<grant>&to=<path>: the hub vouches for the owner, the page gets its owner cookie.
import { HUB_GO_PATH, RETURN_PATH_PARAM, safeReturnPath, verifyGrant } from '@docs-hub/shared/gate'
import { createSessionCookie, OWNER_SESSION_MS } from './cookie.ts'
import type { PageCache } from './page-cache.ts'
import { isPrefetch } from './request.ts'
import { grantRefused, methodNotAllowed, prefetchRefused, redirect } from './responses.ts'
import { burnGrant } from './store.ts'
import { logRefusedAttempt, type Visit } from './visit.ts'

/** Where the hub checks the owner's session and answers with a grant for this page. */
export function hubGoUrl(visit: Visit, path: string): string {
  const query = new URLSearchParams({ [RETURN_PATH_PARAM]: path })
  return `${visit.config.hubOrigin}${HUB_GO_PATH}/${visit.slug}?${query}`
}

export async function handleGrant(visit: Visit, cache: PageCache): Promise<Response> {
  const { request, url, config, db, slug, now } = visit
  // A grant works once, so only the owner's own visit may use it up.
  if (request.method !== 'GET') return methodNotAllowed(request, config.hubOrigin, 'GET')
  if (isPrefetch(request)) return prefetchRefused(request, config.hubOrigin)

  const returnPath = safeReturnPath(url.searchParams.get(RETURN_PATH_PARAM))
  const grant = await verifyGrant(config.grantSecret, url.searchParams.get('t') ?? '', slug, now)
  if (!grant || !(await burnGrant(db, grant))) return refuse(visit, returnPath)
  // Not the cached rule: a cookie with an old cred_version would be refused and sent back to the hub.
  const { credVersion } = await cache.loadRule(db, slug, now)
  // Signing out the other devices sets cred_version to that second (routes/devices.ts of the hub), far above the small
  // counter of every other change: a grant fetched before, maybe with the lost phone, opens nothing after it.
  if (grant.issuedAt <= credVersion) return refuse(visit, returnPath)
  const session = { kind: 'owner', credVersion, expiresAt: now + OWNER_SESSION_MS, linkId: 0 } as const
  return redirect(302, returnPath, await createSessionCookie(config.cookieSecret, slug, session, now))
}

function refuse(visit: Visit, returnPath: string): Response {
  logRefusedAttempt(visit)
  return grantRefused(visit.request, visit.config.hubOrigin, hubGoUrl(visit, returnPath))
}
