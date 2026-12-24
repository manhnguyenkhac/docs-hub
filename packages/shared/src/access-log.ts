import { z } from 'zod'
import { SLUG_PATTERN } from './slug.ts'

// Contract of GET /api/access-log (T4.8), behind the owner's session only (no API token): who opened the pages that are
// not public and who was refused, as the gate wrote it down (apps/gate/src/server/access-log.ts, D-64). The keyed hash
// of the visitor's network that D1 has as well stays there.

/** How somebody got in, or `denied`. Mirrors ACCESS_KINDS of `@docs-hub/db` (checked in the hub Worker). */
export const ACCESS_LOG_KINDS = ['owner', 'password', 'link', 'denied'] as const
export type AccessLogKind = (typeof ACCESS_LOG_KINDS)[number]

/** Days a row stays before the hub's cron deletes it (apps/hub/worker/cron/purge.ts). */
export const ACCESS_LOG_DAYS = 180
/** The same for refusals, which anybody can cause. */
export const DENIED_LOG_DAYS = 14
/**
 * Somebody who was let in gets one row per page, network and kind in this time, with the path that was opened first.
 * Refusals follow another rule: one network can have a row every minute.
 */
export const VISIT_MERGE_MINUTES = 10
/** Refusals that the gate writes per minute, all pages together. */
export const DENIED_ROWS_PER_MINUTE = 3

/** Entries per answer. */
export const ACCESS_LOG_PAGE_SIZE = 50

/** `before` is the `next` of the answer before: `<at>-<id>` of its last entry. Unknown parameters are ignored. */
export const AccessLogQuerySchema = z.object({
  slug: z.string().regex(SLUG_PATTERN).optional(),
  kind: z.enum(ACCESS_LOG_KINDS).optional(),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,15}$/)
    .transform((place) => {
      const [at = 0, id = 0] = place.split('-').map(Number)
      return { at, id }
    })
    .optional(),
})
export type AccessLogQuery = z.output<typeof AccessLogQuerySchema>

export const AccessLogEntrySchema = z.object({
  id: z.int().positive(),
  slug: z.string(),
  /** Null when the page is no longer in the catalog. */
  title: z.string().nullable(),
  kind: z.enum(ACCESS_LOG_KINDS),
  /** Path of the address without its query, percent-encoded; the gate cuts long ones. A visitor can choose it freely. */
  path: z.string(),
  at: z.iso.datetime(),
})
export type AccessLogEntry = z.infer<typeof AccessLogEntrySchema>

export const AccessLogResponseSchema = z.object({
  /** Newest first. */
  entries: z.array(AccessLogEntrySchema),
  /** Send it as `before` to get the entries after these; null when there are none. */
  next: z.string().nullable(),
})
export type AccessLogResponse = z.infer<typeof AccessLogResponseSchema>

/** Filters of the log screen, kept in its URL. A value that is not valid is dropped, as in CatalogSearchSchema. */
const AccessLogSearchSchema = z.object({
  // The router decodes search values as JSON, so `?slug=2026` arrives as a number.
  slug: z.preprocess(
    (value) => (typeof value === 'number' ? String(value) : value),
    z.string().regex(SLUG_PATTERN).optional().catch(undefined),
  ),
  kind: z.enum(ACCESS_LOG_KINDS).optional().catch(undefined),
})
export type AccessLogSearch = z.infer<typeof AccessLogSearchSchema>

/** A dropped value comes back as an explicit `undefined`, for the reason given at parseCatalogSearch. */
export function parseAccessLogSearch(search: Record<string, unknown>): AccessLogSearch {
  const { slug, kind } = AccessLogSearchSchema.parse(search)
  return { slug, kind }
}
