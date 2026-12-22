import { type CustomerChange, mayHaveCommitted } from '@docs-hub/shared'
import { ApiError } from '../api'
import { NOT_SENT_TEXT, NotSent } from '../api-access'
import { notGivenAwayText, unclearChangeText, withGivenAway } from '../customer-outcome'

// Vietnamese text for failed requests of the version history screens.

const OFFLINE = 'Không có kết nối mạng. Kiểm tra mạng rồi thử lại.'

function githubMessage(error: unknown): string | null {
  // `fetch` rejects with a TypeError when there is no answer at all.
  if (error instanceof TypeError) return OFFLINE
  if (!(error instanceof ApiError)) return null
  if (error.status === 429) return 'GitHub đang giới hạn số lần gọi. Đợi vài phút rồi thử lại.'
  if (error.status === 502) return 'GitHub đang không trả lời được. Thử lại sau ít phút.'
  if (error.status === 503) return 'Chưa kết nối được với GitHub vì thiếu cấu hình.'
  return null
}

export function loadErrorMessage(error: unknown, what: string): string {
  if (error instanceof ApiError && error.status === 404) return `Không tìm thấy ${what} trên GitHub.`
  return githubMessage(error) ?? `Không tải được ${what}. Vui lòng thử lại.`
}

/** Whether a restore may have been made although it failed; one that was never sent was not. */
export const restoreUnclear = (error: unknown) => !(error instanceof NotSent) && mayHaveCommitted(error)

/** What the restore screens say about a failed restore, with what the hub did to the access before it failed. */
export const restoreErrorMessage = (error: unknown): string => withGivenAway(restoreFailure(error), error)

/** The page has the content of that version already: another device may have restored it first. */
export const isAlreadyCurrent = (error: unknown) => error instanceof ApiError && error.code === 'already_current'

/** The whole text of a failed restore whose dialog is gone, with the answer about the customer that was sent. */
export function leftRestoreMessage(error: unknown, sent: CustomerChange | null, gone: boolean): string {
  const parts = [restoreErrorMessage(error)]
  if (sent && restoreUnclear(error)) parts.push(unclearChangeText(sent, null, gone, false))
  if (sent === 'transfer' && isAlreadyCurrent(error)) parts.push(notGivenAwayText(gone))
  return parts.filter(Boolean).join(' ')
}

function restoreFailure(error: unknown): string {
  if (error instanceof NotSent) return NOT_SENT_TEXT
  if (mayHaveCommitted(error)) {
    return 'Mất kết nối hoặc GitHub gặp lỗi khi đang khôi phục nên chưa rõ kết quả. Xem lại danh sách phiên bản trước khi thử lại.'
  }
  if (error instanceof ApiError) {
    if (error.status === 404) return 'Không tìm thấy phiên bản này trên GitHub. Tải lại danh sách rồi thử lại.'
    if (error.code === 'already_current') return 'Trang đang có đúng nội dung của phiên bản này, không cần khôi phục.'
    if (error.code === 'invalid_version') {
      return 'Thông tin mô tả trong phiên bản này bị thiếu hoặc sai nên không khôi phục được ở đây. Hãy khôi phục bằng git trên máy tính.'
    }
    if (error.code === 'customer_change_required') {
      return 'Chưa khôi phục: bản này ghi một khách hàng khác. Bấm Khôi phục ở bản đó để chọn sửa tên hay giao cho khách khác.'
    }
    if (error.code === 'head_moved') {
      return 'Repo nội dung vừa có thay đổi khác nên chưa khôi phục. Xem lại danh sách phiên bản rồi thử lại.'
    }
    if (error.code === 'commit_refused') {
      return 'GitHub không cho ghi vào nhánh main của repo nội dung nên chưa khôi phục. Kiểm tra quy tắc bảo vệ nhánh của repo trên GitHub rồi thử lại.'
    }
  }
  return githubMessage(error) ?? 'Không khôi phục được. Vui lòng thử lại.'
}
