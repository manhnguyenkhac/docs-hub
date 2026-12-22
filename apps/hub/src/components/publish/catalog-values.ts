import type { CatalogPage } from '@docs-hub/shared'
import { META_FIELD_LABELS, type MetaField } from '@/lib/meta-form'

const collator = new Intl.Collator('vi')

/** Projects and customers already in use, to suggest the same spelling again. */
export function catalogValues(pages: readonly CatalogPage[]): { projects: string[]; customers: string[] } {
  const sorted = (values: (string | null)[]) =>
    [...new Set(values.filter((value) => value !== null))].sort(collator.compare)
  return { projects: sorted(pages.map((page) => page.project)), customers: sorted(pages.map((page) => page.customer)) }
}

/** Said after moving the form onto a newer version. */
export function conflictText(conflicts: readonly MetaField[]): string {
  if (conflicts.length === 0) return ''
  const labels = conflicts.map((field) => META_FIELD_LABELS[field]).join(', ')
  return ` Phiên bản đó cũng đã sửa: ${labels}; form đang giữ phần bạn gõ.`
}
