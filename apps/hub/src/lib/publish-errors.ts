import { mayHaveCommitted, PublishError, type PublishProgress, siteProblemMessage } from '@docs-hub/shared'
import { ApiError } from './api'
import { NOT_SENT_TEXT, NotSent } from './api-access'

// Vietnamese text for everything that can stop a publish or a metadata change (codes in packages/shared publish.ts).

const MESSAGES: Record<string, string> = {
  aborted: 'Đã huỷ. Chưa có gì được đăng.',
  slug_taken: 'Địa chỉ này vừa được một trang khác dùng. Hãy đổi địa chỉ rồi đăng lại.',
  page_not_found: 'Trang này không còn trong repo nội dung.',
  page_changed:
    'Trang vừa có một phiên bản khác (ví dụ đẩy lên từ máy tính), nên hub chưa ghi đè. Hãy tải phiên bản mới nhất rồi lưu lại.',
  head_moved: 'Repo nội dung đang có thay đổi khác cùng lúc. Đợi vài giây rồi thử lại.',
  commit_refused:
    'GitHub không cho hub ghi vào nhánh main của repo nội dung, nên chưa có gì thay đổi. Kiểm tra quy tắc bảo vệ nhánh của repo trên GitHub rồi thử lại.',
  invalid_site: 'Máy chủ từ chối danh sách file. Kiểm tra lại file và thông tin mô tả.',
  customer_change_required:
    'Khách hàng của trang đã khác nên hub cần biết đó là sửa tên hay giao cho khách khác. Chọn một trong hai rồi thử lại.',
  // The forms cannot change the list: a push that the hub has not seen has, or the hub has lost its note of it. Editing
  // the information asks the question itself.
  copies_deletion_required:
    'Chưa ghi gì: danh sách dữ liệu chỉ nằm trên thiết bị (syncExclude) của trang có tên mà hub chưa ghi nhận, nên hub phải xoá các bản dữ liệu đang giữ và cần bạn đồng ý. Ở trang đó, bấm “Sửa thông tin”, sửa một mục rồi lưu: hub sẽ hỏi ở đó. Sau đó làm lại việc vừa rồi.',
  too_many_exclusions:
    'Danh sách dữ liệu chỉ nằm trên thiết bị (syncExclude) dài quá giới hạn khi cộng cả những tên đang có hiệu lực. Muốn bỏ bớt tên, hãy đăng một bản tắt đồng bộ với danh sách ngắn hơn trước, rồi mới đăng bản bật lại.',
  invalid_meta: 'File page.json của trang bị thiếu hoặc sai nên hub không sửa được. Hãy sửa bằng git trên máy tính.',
  bad_request: 'Máy chủ từ chối dữ liệu gửi lên. Kiểm tra lại thông tin mô tả.',
  unknown_blob: 'GitHub chưa nhận đủ file. Hãy thử lại.',
  blob_mismatch: 'Một file bị hỏng khi gửi. Hãy thử lại.',
  file_too_large: 'Có file lớn hơn 25 MiB.',
  unreadable_file: 'Không đọc được file đã chọn: file đã đổi hoặc không còn trên máy. Hãy chọn lại file.',
  github_busy: 'GitHub đang giới hạn số lần ghi. Đợi vài phút rồi thử lại.',
  github_error: 'GitHub đang gặp lỗi. Hãy thử lại sau ít phút.',
  github_not_configured: 'Hub chưa được nối với GitHub nên chưa ghi được nội dung.',
  network: 'Không kết nối được tới hub. Kiểm tra mạng rồi thử lại.',
  unauthorized: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại ở tab khác rồi quay lại đây bấm thử lại.',
  commit_unknown:
    'Mất kết nối hoặc GitHub gặp lỗi đúng lúc tạo phiên bản nên chưa rõ đã đăng xong hay chưa. Xem lại danh mục trước khi thử lại.',
  not_sent: NOT_SENT_TEXT,
  not_committed: 'Mất mạng sau khi gửi file nên chưa đăng gì. Kiểm tra mạng rồi thử lại.',
}

/** The API error code of a failed call; `network` when there was no answer. */
export function errorCode(error: unknown): string {
  if (error instanceof PublishError || error instanceof ApiError) return error.code
  // The device had no network, so nothing left it.
  if (error instanceof NotSent) return 'not_sent'
  // The File API rejects when a picked file changed or is gone.
  if (error instanceof DOMException) return 'unreadable_file'
  return error instanceof TypeError ? 'network' : 'unknown'
}

export function errorMessage(code: string): string {
  return MESSAGES[code] ?? `Có lỗi (mã ${code}). Vui lòng thử lại.`
}

const MAX_REASONS = 5

/** The text for a failed call; the hub's own reasons when it refused the files of the page. */
export function failureMessage(error: unknown): string {
  const problems = error instanceof PublishError || error instanceof ApiError ? error.problems : []
  // Empty for a problem that the hub knows and this copy of the app does not.
  const reasons = problems.map(siteProblemMessage).filter(Boolean)
  if (reasons.length === 0) return errorMessage(errorCode(error))
  const more = reasons.length > MAX_REASONS ? ` … và ${reasons.length - MAX_REASONS} lỗi khác.` : ''
  return `Máy chủ chưa nhận: ${reasons.slice(0, MAX_REASONS).join(' ')}${more}`
}

/** Like errorCode, but an answer lost while the commit was being made leaves the result open. */
export function publishErrorCode(error: unknown, phase: PublishProgress['phase']): string {
  return phase === 'commit' && !(error instanceof NotSent) && mayHaveCommitted(error)
    ? 'commit_unknown'
    : errorCode(error)
}
