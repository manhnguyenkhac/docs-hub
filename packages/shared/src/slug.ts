/**
 * Cloudflare Pages cuts a branch alias to 28 characters, so a longer slug would not be served at
 * `<slug>.<pages-project>.pages.dev`, and two long slugs could end up at one address (D-59).
 */
export const MAX_SLUG_LENGTH = 28

/** A page slug becomes the Pages branch alias `<slug>.<pages-project>.pages.dev` (docs/ARCHITECTURE.md §3). */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,26}[a-z0-9])?$/

/** Slugs that collide with the Pages production branch or hub hostnames. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(['main', 'www', 'hub', 'api'])

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug)
}
