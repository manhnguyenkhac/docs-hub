import {
  type AccessReset,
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
 * `answer`: what another customer means, when that is known already. `outcome`: after the fact, what the hub said about
 * the access (null: it reset nothing); customerChangeResult says it.
 */
export function describePlan(
  plan: PublishPlan,
  folder: Pick<SiteFolder, 'dir' | 'ignored'> | null,
  limit: number,
  answer?: CustomerChange,
  outcome?: AccessReset | null,
): string[] {
  return [
    `${plan.newPage ? 'Trang mới' : 'Phiên bản mới của'} "${plan.slug}": ${plain(plan.meta.title)}`,
    ...accessLine(plan, answer, outcome),
    ...(folder ? [`Thư mục: ${plain(folder.dir)}`] : []),
    ...(folder && folder.ignored.length > 0 ? [`Bỏ qua: ${itemLines(folder.ignored, '', limit).join(', ')}`] : []),
    ...changeLines(plan, limit),
    ...(plan.customerKept
      ? [`page.json không ghi khách hàng nên giữ khách hàng hiện tại: ${plain(plan.meta.customer ?? '')}`]
      : []),
    ...customerChangeLines(plan, answer, outcome),
    ...warningLines(plan, 'đăng', limit),
  ]
}

/**
 * The same for a build that an app repository publishes: anyone can read the log of a public repo, so without the title
 * and the customer that the hub has for the page.
 */
export function describeAppBuild(plan: PublishPlan, limit: number): string[] {
  return [
    `Phiên bản mới của "${plan.slug}"`,
    ...accessLine(plan),
    ...changeLines(plan, limit),
    ...warningLines(plan, 'đăng', limit),
  ]
}

/** The same for an older version that comes back. */
export function describeRestore(
  plan: RestorePlan,
  limit: number,
  answer?: CustomerChange,
  outcome?: AccessReset | null,
): string[] {
  return [
    `Khôi phục "${plan.slug}" về bản ${plan.restoredFrom.slice(0, 7)}: ${plain(plan.meta.title)}`,
    ...accessLine(plan, answer, outcome),
    ...changeLines(plan, limit),
    ...customerChangeLines(
      plan,
      answer,
      outcome,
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

/**
 * What the new version did to the page, after the fact, as the hub says it (`accessReset`, absent when the page did not
 * change hands); null when there is nothing to say. A rename on top of a version that gave the page away is reset as
 * well, and so is a new page on the slug of an old one. While the reset is pending, the page is never called private.
 */
export function customerChangeResult(
  { customerChange, visibility, newPage }: VersionPlan,
  answer: CustomerChange | undefined,
  accessReset?: AccessReset,
): string | null {
  const reset = customerChangeEffect('transfer', visibility)
  if (accessReset === 'pending') {
    const written = newPage
      ? 'trang mới đã được ghi nhưng ai mở được trang cũ cùng tên'
      : 'bản của khách mới đã được ghi nhưng khách cũ'
    return `Quyền xem của trang chưa được đặt lại: ${written} có thể vẫn mở được trang cho tới khi hub xử lý xong. Mở trang trên hub và đặt về Riêng tư ngay.`
  }
  if (accessReset === 'done') {
    if (answer === 'transfer') return `${CUSTOMER_CHANGE_LABELS.transfer}: ${reset}`
    return `${newPage ? 'Tên trang từng thuộc một trang cũ' : 'Trang đã đổi khách trước đó'} nên ${reset}`
  }
  if (!customerChange || !answer) return null
  const kept = customerChangeEffect('rename', visibility)
  return answer === 'rename'
    ? `${CUSTOMER_CHANGE_LABELS.rename}: ${kept}`
    : `Hub không thấy trang đổi khách nên không đặt lại: ${kept}`
}

/** Who can open the page; a page is not called private while the hub has not reset what an earlier customer had. */
function accessLine(plan: VersionPlan, answer?: CustomerChange, outcome?: AccessReset | null): string[] {
  if (outcome === 'pending' && plan.visibility === 'private') return []
  return [visibilityLine(plan.visibility, resetsAccess(plan, answer, outcome))]
}

/** Whether readers of the page lose it with the new version: what the hub said, or else what the answer asks for. */
const resetsAccess = (plan: VersionPlan, answer?: CustomerChange, outcome?: AccessReset | null) =>
  outcome === undefined ? plan.customerChange !== null && answer === 'transfer' : outcome === 'done'

/** Both answers, or the one that was given; once the hub has said what it did, the result line tells the effect. */
function customerChangeLines(
  { customerChange, visibility }: VersionPlan,
  answer?: CustomerChange,
  outcome?: AccessReset | null,
  says = ({ from, to }: CustomerNames) => `Khách hàng đổi từ ${customerName(from)} thành ${customerName(to)}`,
): string[] {
  if (!customerChange) return []
  const change = says(customerChange)
  const effect = (choice: CustomerChange) =>
    `${CUSTOMER_CHANGE_LABELS[choice]} (${choice}): ${customerChangeEffect(choice, visibility)}`
  if (answer && outcome !== undefined) return [`${change}. ${CUSTOMER_CHANGE_LABELS[answer]} (${answer}).`]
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
    ...exclusionLines(plan, limit),
  ]
}

/** What the hub does when `syncExclude` gets longer. */
export const COPIES_DELETED_TEXT =
  'Hub xoá mọi bản dữ liệu của trang đang giữ vì các bản đó còn chứa phần trên; không hoàn tác được. Thiết bị gửi lại phần được phép khi mở trang. Bản đã sao lưu trong repo docs-hub-backup không bị xoá.'

/** What becomes of data that was only on the devices once it is synced like the rest. */
const NAMES_REMOVED_TEXT =
  'Từ lúc đó các thiết bị dùng chung phần này: thiết bị mở trang sau nhận giá trị của thiết bị đã gửi trước, giá trị riêng của nó chỉ còn trong lịch sử dữ liệu của trang.'

/** What the new version changes about the data that is never uploaded, and what that does on the hub. */
function exclusionLines({ exclusions, meta }: VersionPlan, limit: number): string[] {
  const { added, removed, kept, deletesCopies, isPaused } = exclusions
  const names = (title: string, list: string[]) => (list.length > 0 ? [title, ...itemLines(list, '  · ', limit)] : [])
  return [
    ...names('Dữ liệu từ nay chỉ nằm trên thiết bị (thêm vào syncExclude):', added),
    ...(deletesCopies ? [COPIES_DELETED_TEXT] : []),
    ...names('Bản này không ghi các tên sau nhưng hub vẫn giữ trong syncExclude:', kept),
    ...(kept.length > 0
      ? ['Muốn bỏ hẳn một tên: đăng một bản tắt đồng bộ ("sync": false) đã không còn tên đó, rồi mới đăng bản bật lại.']
      : []),
    ...names('Không còn trong syncExclude, sẽ được gửi lên hub khi trang đồng bộ lại:', removed),
    ...(removed.length > 0 ? [NAMES_REMOVED_TEXT] : []),
    ...(isPaused && meta.sync
      ? [
          'Đồng bộ của trang đang tạm dừng vì page.json trên hub thiếu tên trong syncExclude. Bản này ghi lại đủ tên nên đồng bộ chạy lại sau khi deploy.',
        ]
      : []),
  ]
}

/** The names the hub has kept that the plan did not know of; null when there is none. */
export function keptExclusionsResult({ exclusions }: VersionPlan, kept: readonly string[] = []): string | null {
  const unknown = kept.filter((name) => !exclusions.kept.includes(name))
  return unknown.length > 0 ? `Hub vẫn giữ trong syncExclude: ${itemLines(unknown, '', MAX_KEPT).join(', ')}.` : null
}
const MAX_KEPT = 20

const warningLines = ({ warnings }: VersionPlan, verb: string, limit: number): string[] =>
  warnings.length > 0
    ? [`Cần xem lại nội dung trước khi ${verb}:`, ...itemLines(warnings.map(scanFindingMessage), '  ! ', limit)]
    : []
