import { z } from 'zod'
import type { CatalogVisibility } from './catalog.ts'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './gate.ts'

// Contract of the access API (T3.4, T3.5, T4.6), behind the owner's session only (no API token):
//   GET    /api/pages/:slug/access            → PageAccess
//   PUT    /api/pages/:slug/access            SetVisibility   → PageAccess (409 password_required)
//   POST   /api/pages/:slug/access/password   SetPassword     → PasswordCreated; also sets visibility to `password`
//   POST   /api/pages/:slug/links             CreateShareLink → ShareLinkCreated (409 visibility_not_link)
//   DELETE /api/pages/:slug/links/:id         → PageAccess
//   POST   /api/pages/:slug/take-down         → PageAccess with visibility `gone` (the gate answers 410 to everyone)
//   POST   /api/pages/:slug/put-back          → PageAccess with visibility `private` (409 not_gone)
// A change reaches the gate within its rule cache (30 s).

/** The levels the owner picks from; `gone` has its own endpoints. */
export const SETTABLE_VISIBILITIES = ['private', 'password', 'link', 'public'] as const

export const SetVisibilitySchema = z.strictObject({ visibility: z.enum(SETTABLE_VISIBILITIES) })
export type SetVisibility = z.infer<typeof SetVisibilitySchema>

/** Without `password` the hub generates one. */
export const SetPasswordSchema = z.strictObject({
  password: z.string().trim().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH).optional(),
})
export type SetPassword = z.infer<typeof SetPasswordSchema>

/** The lifetimes the UI offers, in days. */
export const SHARE_LINK_DAYS = [1, 7, 30, 90] as const
export const MAX_SHARE_LINK_DAYS = 365

export const CreateShareLinkSchema = z.strictObject({
  label: z.string().trim().max(100).default(''),
  days: z.number().int().min(1).max(MAX_SHARE_LINK_DAYS),
})
export type CreateShareLink = z.input<typeof CreateShareLinkSchema>

export interface ShareLink {
  id: number
  label: string
  /** ISO 8601 times. */
  expiresAt: string
  revokedAt: string | null
  lastUsedAt: string | null
  useCount: number
}

export interface PageAccess {
  slug: string
  visibility: CatalogVisibility
  hasPassword: boolean
  /** Where the page opens for a visitor; null while the hub does not know the host of the pages. */
  url: string | null
  /** Newest first; revoked and expired links included. */
  links: ShareLink[]
}

/** The only answer that carries the password; it cannot be read again. */
export interface PasswordCreated {
  password: string
  access: PageAccess
}

/** The only answer that carries the share URL; it cannot be read again. */
export interface ShareLinkCreated {
  url: string
  link: ShareLink
}
