/** A page slug becomes the Pages branch alias `<slug>.<pages-project>.pages.dev` (docs/ARCHITECTURE.md §3). */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/

/** Slugs that collide with the Pages production branch or hub hostnames. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(['main', 'www', 'hub', 'api'])

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug)
}

// Explicit .ts extensions: plain Node (prepare-site) loads this package through type stripping.
export * from './catalog.ts'
export * from './page-meta.ts'
export * from './site.ts'
export * from './vi-fold.ts'
