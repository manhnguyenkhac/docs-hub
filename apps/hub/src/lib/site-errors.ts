import {
  checkSiteFiles,
  type PageMeta,
  SITE_MAX_FILE_BYTES,
  type SiteFile,
  type SiteProblem,
  type SiteProblemCode,
  siteProblemMessage,
  syncExcludeAttribute,
} from '@docs-hub/shared'
import type { FieldErrors, MetaField } from './meta-form'

// What the files of a page do not allow in its page.json, said next to the field before anything is sent.

type SiteMeta = Pick<PageMeta, 'entry' | 'spa' | 'sync' | 'syncExclude'>

/** Site rules that a change of page.json alone can break, and the field to fix. */
const PROBLEM_FIELDS: Partial<Record<SiteProblemCode, MetaField>> = {
  entry_missing: 'entry',
  spa_entry: 'spa',
  spa_not_found_page: 'spa',
  sync_service_worker: 'sync',
}

/** How much the tag of sync.js grows with the list; -1 without the tag. */
const tagLength = ({ sync, syncExclude }: SiteMeta) => (sync ? syncExcludeAttribute(syncExclude).length : -1)

/**
 * Only what the change from `saved` to `next` breaks: a page pushed from a computer may have more files than the hub
 * publishes. But the hub does not turn sync on for a page with any problem (checkSiteRules in the Worker), and it does not
 * look at the files when only the list changes: a file without room for the longer tag would stop the deploy.
 */
export function siteErrorsOf(files: readonly SiteFile[], next: SiteMeta, saved: SiteMeta): FieldErrors {
  const turnedOn = next.sync && !saved.sync
  /** The hub looks at the files again. */
  const checked = turnedOn || next.entry !== saved.entry || next.spa !== saved.spa
  const tagGrows = tagLength(next) > tagLength(saved)
  const errors: FieldErrors = {}
  if (!checked && !tagGrows) return errors
  const isTagTooLong = ({ code, path }: SiteProblem) =>
    code === 'file_too_large' &&
    tagGrows &&
    files.some((file) => file.path === path && file.size <= SITE_MAX_FILE_BYTES)
  for (const problem of checkSiteFiles(files, next)) {
    const field = PROBLEM_FIELDS[problem.code]
    if (isTagTooLong(problem)) {
      errors.sync ??= `"${problem.path}" gần 25 MiB nên không còn chỗ để gắn phần đồng bộ.`
    } else if (field && checked) errors[field] ??= siteProblemMessage(problem)
    else if (turnedOn) errors.sync ??= `Hub không bật được mục này. ${siteProblemMessage(problem)}`
  }
  return errors
}
