import { type AccessReset, type CustomerNames, type SiteProblem, siteProblemMessage } from '@docs-hub/shared'
import { safeJson } from './format.ts'

/** A refusal the user can act on. `message` and `details` are Vietnamese and never carry a secret or page content. */
export class HubToolError extends Error {
  /** The hub's error code, or one of this tool's own (`usage`, `network`, `invalid_site`…), for scripts. */
  readonly code: string
  readonly details: readonly string[]
  /** The names the hub asks about, for `customer_change_required`: the question is asked again with them. */
  readonly customer: CustomerNames | null
  /** `done`: the hub gave the page away before it failed (withGivenAway). */
  readonly accessReset: AccessReset | null
  /** The names the hub asks about, for `copies_deletion_required`. */
  readonly exclusions: readonly string[]

  constructor(
    code: string,
    message: string,
    details: readonly string[] = [],
    customer: CustomerNames | null = null,
    accessReset: AccessReset | null = null,
    exclusions: readonly string[] = [],
  ) {
    super(message)
    this.name = 'HubToolError'
    this.code = code
    this.details = details
    this.customer = customer
    this.accessReset = accessReset
    this.exclusions = exclusions
  }
}

/** The command itself is wrong (exit code 2): nothing was tried. */
export class UsageError extends HubToolError {
  constructor(message: string, details: readonly string[] = [], code = 'usage') {
    super(code, message, details)
    this.name = 'UsageError'
  }
}

/** What the hub had done already when a request failed after it gave the page away (D-67). */
export const GIVEN_AWAY =
  'Dù vậy, hub đã giao trang cho khách khác như đã chọn: mật khẩu và link chia sẻ cũ không còn mở được trang, dữ liệu ứng dụng đã lưu đã bị xoá. Đặt lại quyền truy cập trên hub nếu cần.'

/** The failure with what the hub did to the access before it, when `accessReset` of the answer says so. */
export function withGivenAway(failure: HubToolError, accessReset: AccessReset | null): HubToolError {
  if (accessReset !== 'done') return failure
  const { code, message, details, customer, exclusions } = failure
  return new HubToolError(code, `${message} ${GIVEN_AWAY}`, details, customer, accessReset, exclusions)
}

/** What is sent must be what was checked and shown. */
export const fileChanged = (path: string) =>
  new HubToolError('file_changed', `"${path}" thay đổi trong lúc đăng nên đã dừng. Chạy lại lệnh.`)

/** Vietnamese text for an error answer of the hub or an error code of `publishPage`. */
export function hubError(
  code: string,
  status = 0,
  problems: readonly SiteProblem[] = [],
  customer: CustomerNames | null = null,
  exclusions: readonly string[] = [],
): HubToolError {
  if (code === 'customer_change_required' && customer) {
    return new HubToolError(
      code,
      `Chưa ghi gì: ${customerChangeText(customer)} Chạy lại kiểm tra và chọn một trong hai.`,
      [],
      customer,
    )
  }
  if (code === 'copies_deletion_required') {
    const message = `Chưa ghi gì: ${COPIES_DELETION_TEXT} Chạy lại kiểm tra và đồng ý thì mới ghi. Các tên đó:`
    return new HubToolError(code, message, exclusions, null, null, exclusions)
  }
  // Without a text for a problem that a newer hub knows and this copy does not.
  return new HubToolError(code, hubErrorMessage(code, status), problems.map(siteProblemMessage).filter(Boolean))
}

/**
 * The refusal as the log of an app repository may show it: anyone can read it when the repo is public, so it names no
 * customer. It also says what helps there, where nobody can answer a question.
 */
export function appBuildRefusal(error: unknown): unknown {
  if (!(error instanceof HubToolError)) return error
  const { code, details, accessReset } = error
  const message = APP_BUILD_REFUSALS[code]
  return message ? new HubToolError(code, message, details, null, accessReset) : error
}

const APP_BUILD_REFUSALS: Partial<Record<string, string>> = {
  page_not_found:
    'Hub chưa có trang với slug này. Lần đầu, chủ sở hữu đăng trang trên hub; từ đó repo ứng dụng mới cập nhật được. Nếu trang đã có, kiểm tra lại slug.',
  customer_change_required:
    'Chưa ghi gì: bản build ghi khách hàng khác với trang trên hub, mà repo ứng dụng không được đổi khách hàng. Sửa khách hàng trên hub, hoặc bỏ customer khỏi page.json của bản build, rồi chạy lại.',
  copies_deletion_required:
    'Chưa ghi gì: bản build thêm tên vào syncExclude nên hub phải xoá các bản dữ liệu của trang đang giữ, việc này cần chủ sở hữu đồng ý. Thêm các tên đó vào thông tin trang trên hub, rồi chạy lại. Các tên đó:',
}

/** Names a customer exactly, hidden characters written out; no customer is said in words. */
export const customerName = (customer: string | null) => (customer === null ? '(không có)' : safeJson(customer))

/** The question that another customer asks (D-67), in one sentence. */
export const customerChangeText = ({ from, to }: CustomerNames) =>
  `khách hàng của trang đổi từ ${customerName(from)} thành ${customerName(to)}, nên cần biết đây là sửa tên cùng một khách hay giao trang cho khách khác.`

/** Why the copies of the page's data have to go before a version with new names on `syncExclude`. */
export const COPIES_DELETION_TEXT =
  'danh sách dữ liệu chỉ nằm trên thiết bị (syncExclude) có tên mà hub chưa ghi nhận, nên hub phải xoá mọi bản dữ liệu của trang đang giữ.'

function hubErrorMessage(code: string, status: number): string {
  if (status === 401) {
    return 'Hub từ chối token (401): token sai hoặc đã bị thu hồi. Tạo token mới trong mục Cài đặt của hub rồi đặt lại biến môi trường DOCS_HUB_TOKEN.'
  }
  if (status === 403) {
    return 'Token không được phép làm việc này (403): cần token có quyền pages:write.'
  }
  if (status >= 300 && status < 400) {
    return `Hub trả về chuyển hướng (${status}). Token không được gửi sang địa chỉ khác, hãy sửa DOCS_HUB_URL thành địa chỉ gốc của hub.`
  }
  switch (code) {
    case 'network':
      return 'Không kết nối được tới hub. Kiểm tra DOCS_HUB_URL và mạng rồi chạy lại.'
    case 'timeout':
      return 'Hub không trả lời kịp thời. Chạy lại sau ít phút.'
    case 'aborted':
      return 'Đã huỷ.'
    case 'bad_response':
      return 'Hub trả về dữ liệu không đúng dạng. Kiểm tra DOCS_HUB_URL có đúng là địa chỉ hub, và bản docs-hub trên máy có cùng phiên bản với hub.'
    case 'page_not_found':
      return 'Không có trang này trên hub.'
    case 'slug_taken':
      return 'Slug này vừa được một trang khác dùng. Chạy lại để đăng thành phiên bản mới, hoặc chọn slug khác.'
    case 'page_changed':
      return 'Trang vừa có thay đổi mới trên hub nên chưa ghi gì. Xem lại rồi chạy lại lệnh.'
    case 'version_not_found':
      return 'Trang không có phiên bản này.'
    case 'invalid_version':
      return 'page.json của phiên bản này thiếu hoặc hỏng nên không khôi phục được.'
    case 'already_current':
      return 'Phiên bản này đang là bản hiện tại nên không có gì để khôi phục.'
    case 'invalid_meta':
      return 'page.json của trang trên hub không hợp lệ. Sửa trong repo nội dung rồi chạy lại.'
    case 'commit_refused':
      return 'GitHub không cho hub ghi vào nhánh main của repo nội dung nên chưa ghi gì. Kiểm tra quy tắc bảo vệ nhánh của repo trên GitHub rồi chạy lại.'
    case 'customer_change_required':
      return 'Chưa ghi gì: khách hàng của trang đổi. Chạy lại kiểm tra và chọn sửa tên cùng một khách hay giao trang cho khách khác.'
    case 'too_many_exclusions':
      return 'Chưa ghi gì: danh sách dữ liệu chỉ nằm trên thiết bị (syncExclude) dài quá giới hạn khi cộng cả những tên đang có hiệu lực. Muốn bỏ bớt tên, đăng một bản tắt đồng bộ với danh sách ngắn hơn trước, rồi mới đăng bản bật lại.'
    case 'head_moved':
      return 'Repo nội dung đang có thay đổi liên tục nên chưa ghi được. Chạy lại sau ít phút.'
    case 'github_busy':
      return 'GitHub đang giới hạn số request. Chạy lại sau ít phút.'
    case 'github_error':
      return 'Hub không gọi được GitHub. Chạy lại sau ít phút.'
    case 'github_not_configured':
      return 'Hub chưa được cấu hình GitHub App nên chưa đọc hay ghi nội dung trang được.'
    case 'unknown_blob':
      return 'GitHub chưa có một file vừa gửi. Chạy lại lệnh để gửi lại.'
    case 'invalid_site':
      return 'Hub từ chối danh sách file của trang.'
    case 'bad_request':
      return 'Hub từ chối dữ liệu gửi lên. Bản docs-hub trên máy có thể khác phiên bản với hub.'
    case 'blob_mismatch':
      return 'Một file bị sai lệch trên đường truyền nên chưa đăng. Chạy lại lệnh.'
    case 'file_too_large':
      return 'Một file lớn hơn 25 MiB nên chưa đăng.'
    default:
      // The code comes from the network: shown only when it looks like one.
      return `Hub báo lỗi${/^[a-z][a-z0-9_]{0,59}$/.test(code) ? ` ${code}` : ''}${status ? ` (${status})` : ''}.`
  }
}
