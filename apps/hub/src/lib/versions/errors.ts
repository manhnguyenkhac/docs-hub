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

/** The answers about the customer that go with a failed restore. */
export interface SentAnswers {
  /** The one of this attempt. */
  sent: CustomerChange | null
  /** The one that is chosen on the screen now. */
  chosen: CustomerChange | null
  /** The one of the first attempt for this version whose result is unknown (unclearAnswer): the hub may have used it. */
  unclear: CustomerChange | null
}

/** The whole text of a failed restore: why, and what became of the access as far as that is known. */
export function failedRestoreMessage(error: unknown, { sent, chosen, unclear }: SentAnswers, gone: boolean): string {
  const text = restoreErrorMessage(error)
  if (unclear && (restoreUnclear(error) || isAlreadyCurrent(error))) {
    return [text, unclearChangeText(unclear, chosen, gone, false)].filter(Boolean).join(' ')
  }
  // Another device restored it first, maybe as a corrected name: this transfer was not made.
  const given = error instanceof ApiError && error.accessReset === 'done'
  return sent === 'transfer' && isAlreadyCurrent(error) && !given ? `${text} ${notGivenAwayText(gone)}` : text
}

/** One attempt to restore a version of a page, oldest first in a list. */
export interface RestoreAttempt {
  version: unknown
  sent: CustomerChange | null
  status: string
  error: unknown
}

/**
 * The answer that the hub may have used although its own answer got lost: of the first such attempt for the version.
 * If it went through, the next ones found the content restored already. A restore that was made ends the question.
 */
export function unclearAnswer(attempts: readonly RestoreAttempt[], version: unknown): CustomerChange | null {
  let unclear: CustomerChange | null = null
  for (const attempt of attempts) {
    if (attempt.status === 'success') unclear = null
    else if (attempt.status === 'error' && attempt.version === version && restoreUnclear(attempt.error)) {
      unclear ??= attempt.sent
    }
  }
  return unclear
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
    if (error.code === 'copies_deletion_required') {
      return 'Chưa khôi phục: danh sách dữ liệu chỉ nằm trên thiết bị (syncExclude) có tên mà hub chưa ghi nhận, nên hub phải xoá các bản dữ liệu đang giữ. Bấm Khôi phục ở bản đó lần nữa để xem câu hỏi và đồng ý.'
    }
    if (error.code === 'too_many_exclusions') {
      return 'Chưa khôi phục: danh sách dữ liệu chỉ nằm trên thiết bị (syncExclude) của bản này cộng với danh sách hiện tại dài quá giới hạn. Hãy rút ngắn danh sách hiện tại trước: bấm “Sửa đồng bộ” ở mục Thông tin mô tả, tắt đồng bộ, bỏ bớt tên rồi lưu, sau đó mới bật lại.'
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
