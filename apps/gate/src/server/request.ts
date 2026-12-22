// What kind of request this is. Browsers send Sec-Fetch-* on every https request; the Accept fallback is for the rest.

/** The answer is shown to a person, whatever the method. */
export function wantsDocument(request: Request): boolean {
  const mode = request.headers.get('Sec-Fetch-Mode')
  return mode === null ? (request.headers.get('Accept') ?? '').includes('text/html') : mode === 'navigate'
}

/** A page being opened, as opposed to a subresource, a fetch or a form. */
export function isNavigation(request: Request): boolean {
  return (request.method === 'GET' || request.method === 'HEAD') && wantsDocument(request)
}

/** Opened by a person, not in a frame: a page can load frames in a loop, also of another page. */
export function isOpenedInTab(request: Request): boolean {
  return (request.headers.get('Sec-Fetch-Dest') ?? 'document') === 'document'
}

/** A browser loading ahead of the user's click (Chrome, Safari: Sec-Purpose or Purpose; Firefox: X-Moz). */
export function isPrefetch(request: Request): boolean {
  return ['Sec-Purpose', 'Purpose', 'X-Moz'].some((name) => /prefetch|prerender/i.test(request.headers.get(name) ?? ''))
}

/**
 * True for a form the page itself sent. Every page shares the site pages.dev, so SameSite cookies do not tell one
 * page's request from another's: Origin has to match, and Sec-Fetch-Site when the browser sends it.
 */
export function isSameOrigin(request: Request, origin: string): boolean {
  const site = request.headers.get('Sec-Fetch-Site')
  return request.headers.get('Origin') === origin && (site === null || site === 'same-origin')
}
