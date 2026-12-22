import { type SiteProblem, siteProblemMessage } from '@docs-hub/shared'

/** A refusal the user can act on. `message` and `details` are Vietnamese and never carry a secret or page content. */
export class HubToolError extends Error {
  /** The hub's error code, or one of this tool's own (`usage`, `network`, `invalid_site`…), for scripts. */
  readonly code: string
  readonly details: readonly string[]

  constructor(code: string, message: string, details: readonly string[] = []) {
    super(message)
    this.name = 'HubToolError'
    this.code = code
    this.details = details
  }
}

/** The command itself is wrong (exit code 2): nothing was tried. */
export class UsageError extends HubToolError {
  constructor(message: string, details: readonly string[] = [], code = 'usage') {
    super(code, message, details)
    this.name = 'UsageError'
  }
}

/** What is sent must be what was checked and shown. */
export const fileChanged = (path: string) =>
  new HubToolError('file_changed', `"${path}" thay đổi trong lúc đăng nên đã dừng. Chạy lại lệnh.`)

/** Vietnamese text for an error answer of the hub or an error code of `publishPage`. */
export function hubError(code: string, status = 0, problems: readonly SiteProblem[] = []): HubToolError {
  // Without a text for a problem that a newer hub knows and this copy does not.
  return new HubToolError(code, hubErrorMessage(code, status), problems.map(siteProblemMessage).filter(Boolean))
}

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
