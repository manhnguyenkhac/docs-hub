import {
  type CatalogVisibility,
  CUSTOMER_CHANGE_LABELS,
  CUSTOMER_CHANGES,
  type CustomerChange,
  type CustomerNames,
  scanFindingMessage,
} from '@docs-hub/shared'
import { customerName } from './errors.ts'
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

/**
 * What publishing the plan changes, for the person who decides; `folder` is null for files that were given inline.
 * `answer`: what another customer means, when that is known already.
 */
export function describePlan(
  plan: PublishPlan,
  folder: Pick<SiteFolder, 'dir' | 'ignored'> | null,
  limit: number,
  answer?: CustomerChange,
): string[] {
  return [
    `${plan.newPage ? 'Trang mới' : 'Phiên bản mới của'} "${plan.slug}": ${plain(plan.meta.title)}`,
    visibilityLine(plan.visibility, plan.customerChange !== null && answer === 'transfer'),
    ...(folder ? [`Thư mục: ${plain(folder.dir)}`] : []),
    ...(folder && folder.ignored.length > 0 ? [`Bỏ qua: ${itemLines(folder.ignored, '', limit).join(', ')}`] : []),
    ...changeLines(plan, limit),
    ...(plan.customerKept
      ? [`page.json không ghi khách hàng nên giữ khách hàng hiện tại: ${plain(plan.meta.customer ?? '')}`]
      : []),
    ...customerChangeLines(plan, answer),
    ...warningLines(plan, 'đăng', limit),
  ]
}

/** The same for an older version that comes back. */
export function describeRestore(plan: RestorePlan, limit: number, answer?: CustomerChange): string[] {
  return [
    `Khôi phục "${plan.slug}" về bản ${plan.restoredFrom.slice(0, 7)}: ${plain(plan.meta.title)}`,
    visibilityLine(plan.visibility, plan.customerChange !== null && answer === 'transfer'),
    ...changeLines(plan, limit),
    ...customerChangeLines(
      plan,
      answer,
      ({ from, to }) =>
        `Bản cũ thuộc khách hàng khác: bản cũ ghi ${customerName(to)}, trang hiện ghi ${customerName(from)}`,
    ),
    ...warningLines(plan, 'khôi phục', limit),
  ]
}

/** What each answer does on the hub (D-67). A page that is taken down stays so. */
export function customerChangeEffect(answer: CustomerChange, visibility: CatalogVisibility | null): string {
  return answer === 'rename'
    ? 'quyền xem, mật khẩu, link chia sẻ và dữ liệu ứng dụng đã lưu của trang giữ nguyên.'
    : `hub ${visibility === 'gone' ? '' : 'đưa trang về Riêng tư, '}xoá mật khẩu, thu hồi mọi link chia sẻ và xoá dữ liệu ứng dụng đã lưu của trang; không hoàn tác được.`
}

/** What the new version did to the page, after the fact; null when the customer stayed. */
export function customerChangeResult(
  { customerChange, visibility }: VersionPlan,
  answer: CustomerChange | undefined,
): string | null {
  return customerChange && answer
    ? `${CUSTOMER_CHANGE_LABELS[answer]}: ${customerChangeEffect(answer, visibility)}`
    : null
}

/** Both answers, or the one that was given. */
function customerChangeLines(
  { customerChange, visibility }: VersionPlan,
  answer?: CustomerChange,
  says = ({ from, to }: CustomerNames) => `Khách hàng đổi từ ${customerName(from)} thành ${customerName(to)}`,
): string[] {
  if (!customerChange) return []
  const change = says(customerChange)
  const effect = (choice: CustomerChange) =>
    `${CUSTOMER_CHANGE_LABELS[choice]} (${choice}): ${customerChangeEffect(choice, visibility)}`
  if (answer) return [`${change}. ${effect(answer)}`]
  return [`${change}. Cần chọn một trong hai:`, ...CUSTOMER_CHANGES.map((choice) => `  ? ${effect(choice)}`)]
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
