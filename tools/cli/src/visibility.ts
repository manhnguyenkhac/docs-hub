import { type CatalogPage, type CatalogVisibility, VISIBILITY_LABELS } from '@docs-hub/shared'

// Who can open a page. `null` stands for a page that the hub does not list: it may have been pushed a moment ago.

/** Whether someone other than the owner may see a new version. An unknown level counts as shared. */
export function isShared(
  visibility: CatalogVisibility | null,
): visibility is Exclude<CatalogVisibility, 'private' | 'gone'> | null {
  return visibility !== 'private' && visibility !== 'gone'
}

/**
 * Who can open the page, from its row in the catalog. The level is kept by slug: a new page is private, but it inherits
 * the level of a page of that name which is still listed.
 */
export function visibilityOf(listed: CatalogPage | undefined, newPage: boolean): CatalogVisibility | null {
  return listed?.visibility ?? (newPage ? 'private' : null)
}

/** `reset`: the new version makes the page private, so its readers will not see it. */
export function visibilityLine(visibility: CatalogVisibility | null, reset = false): string {
  const level = visibility === null ? 'chưa rõ (trang chưa có trong danh mục của hub)' : VISIBILITY_LABELS[visibility]
  const seen = isShared(visibility) && !reset
  return `Quyền xem: ${level}${seen ? '. Người khác có thể thấy nội dung mới ngay sau khi deploy' : ''}`
}
