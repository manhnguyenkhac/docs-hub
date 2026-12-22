import { HUB_GO_PATH, RETURN_PATH_PARAM, safeReturnPath } from './gate.ts'
import { isValidSlug } from './slug.ts'

// `/go/<slug>` and the way back to it through the sign-in: the Worker sends a signed-out visitor to
// `/login?next=<hubGoPath>`, and the SPA hands `next` to the sign-in only after parseHubGoPath.

const MAX_GO_PATH = 2000

/** `/go/<slug>`, with `?to=` when the visitor came for another path than the start of the page. */
export function hubGoPath(slug: string, to = '/'): string {
  const path = `${HUB_GO_PATH}/${slug}`
  return to === '/' ? path : `${path}?${new URLSearchParams({ [RETURN_PATH_PARAM]: to })}`
}

/**
 * The `/go/<slug>` path in `value`, rebuilt from its checked parts, or undefined for anything else: another origin,
 * another hub path, an invalid slug. An unsafe `to` is dropped. This is what keeps `/login?next=` from being an open
 * redirect.
 */
export function parseHubGoPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_GO_PATH || !value.startsWith(`${HUB_GO_PATH}/`)) return undefined
  let url: URL
  try {
    url = new URL(value, 'https://hub.invalid')
  } catch {
    return undefined
  }
  const slug = url.pathname.slice(HUB_GO_PATH.length + 1)
  // Checked after parsing, which resolves `..` segments.
  if (url.origin !== 'https://hub.invalid' || !url.pathname.startsWith(`${HUB_GO_PATH}/`) || !isValidSlug(slug)) {
    return undefined
  }
  return hubGoPath(slug, safeReturnPath(url.searchParams.get(RETURN_PATH_PARAM)))
}
