import { excludedNames, PAGE_TYPES, type PageMeta, PageMetaSchema } from '@docs-hub/shared'
import { z } from 'zod'
import { HubToolError, UsageError } from './errors.ts'

/** Metadata given with one command. A blank text or an empty list removes an optional field. */
export interface MetaOverrides {
  title?: string | undefined
  type?: string | undefined
  project?: string | undefined
  customer?: string | undefined
  status?: string | undefined
  summary?: string | undefined
  tags?: string[] | undefined
  entry?: string | undefined
  spa?: boolean | undefined
}

/** One line per problem, in Vietnamese, without the refused value. */
export function issueLines(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`)
}

/** Vietnamese messages for one `safeParse`, without changing zod for the whole process. */
export const vietnamese = { error: z.locales.vi().localeError }

/**
 * The metadata of the new version: a page.json replaces what the hub has as a whole, as a `git push` of it would;
 * without one the current metadata stays. Single overrides win over both. Only the customer is not cleared by a page.json
 * that has none: the hub deletes data of the page when it changes, which must not happen because of a forgotten line.
 */
export function resolveMeta(current: PageMeta | null, pageJson: unknown, overrides: MetaOverrides): PageMeta {
  if (pageJson !== undefined && (pageJson === null || typeof pageJson !== 'object' || Array.isArray(pageJson))) {
    throw new HubToolError('invalid_metadata', 'page.json phải là một object JSON.')
  }
  const merged: Record<string, unknown> = {
    status: current?.status ?? 'active',
    ...(current?.customer === undefined ? {} : { customer: current.customer }),
    ...(pageJson ?? current),
  }
  for (const [field, value] of Object.entries(overrides)) {
    if (value === undefined) continue
    if (typeof value === 'string' && value.trim() === '') delete merged[field]
    else merged[field] = value
  }
  const missing = ['title', 'type', 'project'].filter((field) => merged[field] === undefined)
  if (missing.length > 0) {
    throw new UsageError(
      `${current === null ? 'Trang chưa có trên hub nên cần' : 'Trang cần'} thêm thông tin: ${missing.join(', ')}. Điền bằng tham số cùng tên hoặc page.json; type là một trong: ${PAGE_TYPES.join(', ')}.`,
      [],
      'missing_metadata',
    )
  }
  const result = PageMetaSchema.safeParse(merged, vietnamese)
  if (!result.success) {
    throw new HubToolError('invalid_metadata', 'Thông tin trang không hợp lệ:', issueLines(result.error))
  }
  return result.data
}

/** Names of the fields that differ between two versions of the metadata. The order of an exclusion list means nothing. */
export function changedFields(before: PageMeta, after: PageMeta): string[] {
  const values = (meta: PageMeta): Record<string, unknown> => ({
    ...meta,
    $schema: undefined,
    syncExclude: excludedNames(meta.syncExclude),
  })
  const [a, b] = [values(before), values(after)]
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((field) => JSON.stringify(a[field]) !== JSON.stringify(b[field]))
    .sort()
}
