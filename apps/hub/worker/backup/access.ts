import { type Db, eq, isNull, pageAccess, pages, shareLinks, sql } from '@docs-hub/db'
import type { AccessBackup } from '@docs-hub/shared'

/**
 * How every page of the catalog is shared. This leaves D1 for Git and the owner's files, so it selects no password
 * hash, salt, token hash or cred_version; use counts are left out too, or every visit would be a change to back up.
 */
export async function readAccessBackup(db: Db): Promise<AccessBackup> {
  const [rows, links] = await db.batch([
    db
      .select({
        slug: pages.slug,
        visibility: pageAccess.visibility,
        hasPassword: sql<number>`${pageAccess.passwordHash} IS NOT NULL`,
      })
      .from(pages)
      .leftJoin(pageAccess, eq(pageAccess.slug, pages.slug))
      .orderBy(pages.slug),
    db
      .select({ slug: shareLinks.slug, label: shareLinks.label, expiresAt: shareLinks.expiresAt })
      .from(shareLinks)
      .where(isNull(shareLinks.revokedAt))
      .orderBy(shareLinks.id),
  ])
  return {
    pages: rows.map(({ slug, visibility, hasPassword }) => ({
      slug,
      visibility: visibility ?? 'private',
      hasPassword: hasPassword === 1,
      links: links
        .filter((link) => link.slug === slug)
        .map(({ label, expiresAt }) => ({ label, expiresAt: expiresAt.toISOString() })),
    })),
  }
}
