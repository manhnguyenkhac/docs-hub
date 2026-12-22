import { scanFindingMessage } from '@docs-hub/shared'
import { formatBytes, plain } from './format.ts'
import type { PublishPlan } from './publish.ts'
import type { RestorePlan } from './restore.ts'
import type { SiteFolder } from './site-folder.ts'
import type { VersionPlan } from './version-plan.ts'
import { visibilityLine } from './visibility.ts'

/** The first `limit` items, one per line, then how many more there are. */
export function itemLines(items: readonly string[], prefix: string, limit: number): string[] {
  const lines = items.slice(0, limit).map((item) => `${prefix}${plain(item)}`)
  return items.length > limit ? [...lines, `${prefix}… và ${items.length - limit} mục nữa`] : lines
}

/** What publishing the plan changes, for the person who decides; `folder` is null for files that were given inline. */
export function describePlan(
  plan: PublishPlan,
  folder: Pick<SiteFolder, 'dir' | 'ignored'> | null,
  limit: number,
): string[] {
  return [
    `${plan.newPage ? 'Trang mới' : 'Phiên bản mới của'} "${plan.slug}": ${plain(plan.meta.title)}`,
    visibilityLine(plan.visibility),
    ...(folder ? [`Thư mục: ${plain(folder.dir)}`] : []),
    ...(folder && folder.ignored.length > 0 ? [`Bỏ qua: ${itemLines(folder.ignored, '', limit).join(', ')}`] : []),
    ...changeLines(plan, limit),
    ...(plan.customerKept
      ? [`page.json không ghi khách hàng nên giữ khách hàng hiện tại: ${plain(plan.meta.customer ?? '')}`]
      : []),
    ...warningLines(plan, 'đăng', limit),
  ]
}

/** The same for an older version that comes back. */
export function describeRestore(plan: RestorePlan, limit: number): string[] {
  return [
    `Khôi phục "${plan.slug}" về bản ${plan.restoredFrom.slice(0, 7)}: ${plain(plan.meta.title)}`,
    visibilityLine(plan.visibility),
    ...changeLines(plan, limit),
    ...warningLines(plan, 'khôi phục', limit),
  ]
}

function changeLines(plan: VersionPlan, limit: number): string[] {
  const { added = [], changed = [], removed = [], unchanged = 0 } = plan.changes ?? {}
  const counts = `${added.length} mới, ${changed.length} đổi, ${removed.length} bỏ, ${unchanged} giữ nguyên`
  return [
    `File: ${plan.files.length} (${formatBytes(plan.bytes)})`,
    ...(plan.changes
      ? plan.newPage
        ? []
        : [`So với bản hiện tại: ${counts}`]
      : ['Không so sánh được với bản hiện tại vì trang có quá nhiều file: không biết file nào sẽ bị bỏ.']),
    ...itemLines(added, '  + ', limit),
    ...itemLines(changed, '  ~ ', limit),
    ...itemLines(removed, '  - ', limit),
    ...(plan.metaChanges.length > 0 ? [`Thông tin đổi: ${plan.metaChanges.join(', ')}`] : []),
  ]
}

const warningLines = ({ warnings }: VersionPlan, verb: string, limit: number): string[] =>
  warnings.length > 0
    ? [`Cần xem lại nội dung trước khi ${verb}:`, ...itemLines(warnings.map(scanFindingMessage), '  ! ', limit)]
    : []
