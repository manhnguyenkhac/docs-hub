import { type CatalogVisibility, VISIBILITY_LABELS } from '@docs-hub/shared'
import type { HubClient } from './hub.ts'

// Who can open a page. `null` stands for a page that the hub does not list: it may have been pushed a moment ago.

/** Whether someone other than the owner may see a new version. An unknown level counts as shared. */
export function isShared(visibility: CatalogVisibility | null): boolean {
  return visibility !== 'private' && visibility !== 'gone'
}

/**
 * Who can open the page now. The level is kept by slug: a new page (`exists` false) is private, but it inherits the
 * level of a page of that name which is still listed.
 */
export async function pageVisibility(hub: HubClient, slug: string, exists = true): Promise<CatalogVisibility | null> {
  const listed = (await hub.pages()).find((page) => page.slug === slug)?.visibility
  return listed ?? (exists ? null : 'private')
}

export function visibilityLine(visibility: CatalogVisibility | null): string {
  const level = visibility === null ? 'chưa rõ (trang chưa có trong danh mục của hub)' : VISIBILITY_LABELS[visibility]
  return `Quyền xem: ${level}${isShared(visibility) ? '. Người khác có thể thấy nội dung mới ngay sau khi deploy' : ''}`
}
