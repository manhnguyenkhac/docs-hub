import { COMMIT_SHA_PATTERN } from '@docs-hub/shared'
import { z } from 'zod'

const commit = z.string().regex(COMMIT_SHA_PATTERN).optional().catch(undefined)

/** The two versions of the compare screen, kept in its URL (`?from=<commit>&to=<commit>`). */
const CompareSearchSchema = z.object({ from: commit, to: commit })
export type CompareSearch = z.infer<typeof CompareSearchSchema>

/** A value that is not a commit is dropped, and comes back as an explicit `undefined` (see parseCatalogSearch). */
export function parseCompareSearch(search: Record<string, unknown>): CompareSearch {
  const { from, to } = CompareSearchSchema.parse(search)
  return { from, to }
}
