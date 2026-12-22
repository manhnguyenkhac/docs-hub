import { scanFindingMessage } from '@docs-hub/shared'
import { formatBytes, plain } from './format.ts'
import type { PublishPlan, PublishWarning } from './publish.ts'
import type { SiteFolder } from './site-folder.ts'
import { visibilityLine } from './visibility.ts'

/** The first `limit` items, one per line, then how many more there are. */
export function itemLines(items: readonly string[], prefix: string, limit: number): string[] {
  const lines = items.slice(0, limit).map((item) => `${prefix}${plain(item)}`)
  return items.length > limit ? [...lines, `${prefix}… và ${items.length - limit} mục nữa`] : lines
}

export function warningMessage({ kind, path, samples }: PublishWarning): string {
  return kind === 'not_scanned'
    ? `"${path}" lớn hơn 5 MB nên chưa được kiểm tra nội dung.`
    : scanFindingMessage({ kind, path, samples })
}

/** What publishing the plan changes, for the person who decides; `folder` is null for files that were given inline. */
export function describePlan(
  plan: PublishPlan,
  folder: Pick<SiteFolder, 'dir' | 'ignored'> | null,
  limit: number,
): string[] {
  const { added = [], changed = [], removed = [], unchanged = 0 } = plan.changes ?? {}
  return [
    `${plan.base ? 'Phiên bản mới của' : 'Trang mới'} "${plan.slug}": ${plain(plan.meta.title)}`,
    visibilityLine(plan.visibility),
    ...(folder ? [`Thư mục: ${plain(folder.dir)}`] : []),
    `File: ${plan.files.length} (${formatBytes(plan.bytes)})`,
    ...(plan.base && plan.changes
      ? [
          `So với bản hiện tại: ${added.length} mới, ${changed.length} đổi, ${removed.length} bỏ, ${unchanged} giữ nguyên`,
        ]
      : []),
    ...(plan.changes
      ? []
      : ['Không so sánh được với bản hiện tại vì trang có quá nhiều file: không biết file nào sẽ bị bỏ.']),
    ...itemLines(added, '  + ', limit),
    ...itemLines(changed, '  ~ ', limit),
    ...itemLines(removed, '  - ', limit),
    ...(plan.metaChanges.length > 0 ? [`Thông tin đổi: ${plan.metaChanges.join(', ')}`] : []),
    ...(folder && folder.ignored.length > 0 ? [`Bỏ qua: ${itemLines(folder.ignored, '', limit).join(', ')}`] : []),
    ...(plan.warnings.length > 0
      ? ['Cần xem lại nội dung trước khi đăng:', ...itemLines(plan.warnings.map(warningMessage), '  ! ', limit)]
      : []),
  ]
}
