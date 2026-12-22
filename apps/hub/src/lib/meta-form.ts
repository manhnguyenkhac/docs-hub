import {
  type CatalogPage,
  type CustomerChange,
  type CustomerNames,
  isValidSlug,
  MAX_SLUG_LENGTH,
  PAGE_STATUSES,
  PAGE_TYPES,
  type PageMeta,
  PageMetaSchema,
  viFold,
} from '@docs-hub/shared'
import { z } from 'zod'

// The page.json form as text: what the inputs hold, how it becomes valid metadata, and how typed text survives a
// version that changed underneath. Shared by the publish screen and the metadata section.

export const MetaDraftSchema = z.object({
  title: z.string(),
  type: z.enum(['', ...PAGE_TYPES]),
  project: z.string(),
  customer: z.string(),
  status: z.enum(PAGE_STATUSES),
  summary: z.string(),
  /** Comma-separated. */
  tags: z.string(),
  appliesTo: z.string(),
  verifiedAt: z.string(),
  entry: z.string(),
  spa: z.boolean(),
  sync: z.boolean(),
})
export type MetaDraft = z.infer<typeof MetaDraftSchema>
export type MetaField = keyof MetaDraft
export type FieldErrors = Partial<Record<MetaField, string>>

export const META_FIELD_LABELS: Record<MetaField, string> = {
  title: 'Tiêu đề',
  type: 'Loại trang',
  project: 'Dự án',
  customer: 'Khách hàng',
  status: 'Trạng thái',
  summary: 'Mô tả ngắn',
  tags: 'Thẻ',
  appliesTo: 'Áp dụng cho',
  verifiedAt: 'Ngày xác minh',
  entry: 'File mở đầu tiên',
  spa: 'Ứng dụng một trang',
  sync: 'Đồng bộ dữ liệu',
}

export const EMPTY_DRAFT: MetaDraft = {
  title: '',
  type: '',
  project: '',
  customer: '',
  status: 'active',
  summary: '',
  tags: '',
  appliesTo: '',
  verifiedAt: '',
  entry: 'index.html',
  spa: false,
  sync: false,
}

export function draftOf(meta: PageMeta): MetaDraft {
  return {
    title: meta.title,
    type: meta.type,
    project: meta.project,
    customer: meta.customer ?? '',
    status: meta.status,
    summary: meta.summary ?? '',
    tags: meta.tags.join(', '),
    appliesTo: meta.appliesTo ?? '',
    verifiedAt: meta.verifiedAt ?? '',
    entry: meta.entry,
    spa: meta.spa,
    sync: meta.sync,
  }
}

const parseTags = (text: string): string[] => [
  ...new Set(
    text
      .split(',')
      .map((tag) => tag.trim().replace(/^#+/, '').trim())
      .filter(Boolean),
  ),
]

const REQUIRED_MESSAGES: FieldErrors = {
  title: 'Nhập tiêu đề của trang.',
  type: 'Chọn loại trang.',
  project: 'Nhập dự án hoặc nhóm của trang.',
  verifiedAt: 'Ngày không hợp lệ.',
  entry: 'Chọn một file .html; tên file không được có các ký tự \\ : ? #',
}

/** Valid metadata, or one Vietnamese message per field that is not. `saved` keeps what the form does not show. */
export function parseDraft(
  draft: MetaDraft,
  saved: PageMeta | null,
): { meta: PageMeta; errors: null } | { meta: null; errors: FieldErrors } {
  const optional = (value: string) => value.trim() || undefined
  const fields = {
    $schema: saved?.$schema,
    title: draft.title,
    type: draft.type,
    project: draft.project,
    customer: optional(draft.customer),
    status: draft.status,
    summary: optional(draft.summary),
    tags: parseTags(draft.tags),
    appliesTo: optional(draft.appliesTo),
    verifiedAt: optional(draft.verifiedAt),
    entry: draft.entry.trim(),
    spa: draft.spa,
    sync: draft.sync,
    syncExclude: saved?.syncExclude,
  }
  // Optional fields left blank are absent from page.json, not empty.
  const parsed = PageMetaSchema.safeParse(
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
  )
  if (parsed.success) return { meta: parsed.data, errors: null }
  const errors: FieldErrors = {}
  for (const issue of parsed.error.issues) {
    const field = issue.path[0] as MetaField
    errors[field] ??=
      field === 'tags'
        ? 'Tối đa 20 thẻ, mỗi thẻ tối đa 40 ký tự; cách nhau bằng dấu phẩy.'
        : issue.code === 'too_big'
          ? `Dài quá: tối đa ${issue.maximum} ký tự.`
          : (REQUIRED_MESSAGES[field] ?? 'Giá trị không hợp lệ.')
  }
  return { meta: null, errors }
}

export function sameDraft(a: MetaDraft, b: MetaDraft): boolean {
  return (Object.keys(a) as MetaField[]).every((field) => a[field] === b[field])
}

/**
 * Moves what the owner typed onto a newer version of the page: a field they changed keeps their text, every other
 * field takes the new value. `conflicts` are the fields changed on both sides.
 */
export function rebaseDraft(
  draft: MetaDraft,
  saved: MetaDraft,
  current: MetaDraft,
): { draft: MetaDraft; conflicts: MetaField[] } {
  const typed = (Object.keys(draft) as MetaField[]).filter((field) => draft[field] !== saved[field])
  return {
    draft: { ...current, ...Object.fromEntries(typed.map((field) => [field, draft[field]])) },
    conflicts: typed.filter((field) => current[field] !== saved[field] && current[field] !== draft[field]),
  }
}

/**
 * The customer before and after the change when the draft names another one, so the owner says what that means
 * (rename or transfer); null when it stays the same or the page is new.
 */
export function customerNames(draft: MetaDraft, saved: PageMeta | null): CustomerNames | null {
  if (saved === null) return null
  const to = draft.customer.trim() || null
  const from = saved.customer ?? null
  return to === from ? null : { from, to }
}

/** An address for the title: "Cài đặt máy chủ (bản 2)" → "cai-dat-may-chu-ban-2"; empty when nothing is usable. */
export function suggestSlug(title: string): string {
  const words = viFold(title)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  let slug = ''
  for (const word of words) {
    const longer = slug ? `${slug}-${word}` : word
    if (longer.length > MAX_SLUG_LENGTH) break
    slug = longer
  }
  slug ||= (words[0] ?? '').slice(0, MAX_SLUG_LENGTH)
  return slug && !isValidSlug(slug) ? `trang-${slug}` : slug
}

/** Why a new page cannot have this address; null when it can. */
export function slugProblem(
  slug: string,
  pages: readonly CatalogPage[],
): { message: string; taken: CatalogPage | null } | null {
  if (slug === '') return { message: 'Nhập địa chỉ của trang.', taken: null }
  if (!isValidSlug(slug)) {
    return {
      message: `Chỉ dùng chữ thường không dấu, số và dấu gạch ngang (không ở đầu hoặc cuối), tối đa ${MAX_SLUG_LENGTH} ký tự; không dùng main, www, hub, api.`,
      taken: null,
    }
  }
  const taken = pages.find((page) => page.slug === slug)
  return taken ? { message: `Địa chỉ này đã là của trang "${taken.title}".`, taken } : null
}

/** The catalog entry after a saved change, shown while the hub's own answer is on its way. */
export function withMeta(page: CatalogPage, meta: PageMeta, customerChange: CustomerChange | null = null): CatalogPage {
  const searchable = [meta.title, meta.summary, meta.project, meta.customer, meta.appliesTo, ...meta.tags, page.slug]
  // A corrected name keeps the access; another customer, or a change the owner did not explain, resets it (D-48).
  const reassigned = (meta.customer ?? null) !== page.customer && customerChange !== 'rename'
  return {
    ...page,
    title: meta.title,
    type: meta.type,
    project: meta.project,
    customer: meta.customer ?? null,
    status: meta.status,
    summary: meta.summary ?? null,
    tags: meta.tags,
    appliesTo: meta.appliesTo ?? null,
    verifiedAt: meta.verifiedAt ?? null,
    searchText: viFold(searchable.filter(Boolean).join(' ')),
    // A page that was taken down stays down, whoever it belongs to (D-55).
    visibility: reassigned && page.visibility !== 'gone' ? 'private' : page.visibility,
    deployStatus: 'pending',
  }
}
