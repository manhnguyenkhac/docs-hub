import { describe, expect, it } from 'vitest'
import { ApiError } from '../api'
import {
  failedRestoreMessage,
  loadErrorMessage,
  type RestoreAttempt,
  restoreErrorMessage,
  unclearAnswer,
} from './errors'

describe('restoreErrorMessage', () => {
  it('has its own text for every documented error', () => {
    const messages = [
      new ApiError(404, 'version_not_found'),
      new ApiError(409, 'already_current'),
      new ApiError(409, 'invalid_version'),
      new ApiError(409, 'head_moved'),
      new ApiError(409, 'commit_refused'),
      new ApiError(409, 'customer_change_required'),
      new ApiError(409, 'copies_deletion_required'),
      new ApiError(409, 'too_many_exclusions'),
      new ApiError(429, 'github_busy'),
      new ApiError(503, 'github_not_configured'),
      new ApiError(502, 'github_error'),
    ].map(restoreErrorMessage)
    expect(new Set(messages).size).toBe(messages.length)
  })

  it('does not promise that nothing happened when the answer got lost', () => {
    for (const error of [
      new TypeError('Failed to fetch'),
      new ApiError(502, 'github_error'),
      new ApiError(500, 'internal_error'),
      new ApiError(503, 'http_503'),
    ]) {
      expect(restoreErrorMessage(error)).toContain('chưa rõ kết quả')
    }
  })

  it('says that the page was given away when the hub did that before the restore failed', () => {
    const refused = new ApiError(409, 'commit_refused', [], null, 'done')
    expect(restoreErrorMessage(refused)).toBe(
      `${restoreErrorMessage(new ApiError(409, 'commit_refused'))} Dù vậy, hub đã làm theo lựa chọn “Giao cho khách khác”: mật khẩu và link chia sẻ cũ không còn mở được trang, dữ liệu ứng dụng đã lưu đã bị xoá. Hãy đặt lại quyền truy cập nếu cần.`,
    )
  })
})

describe('failedRestoreMessage', () => {
  const current = new ApiError(409, 'already_current')
  const lost = new TypeError('Failed to fetch')
  const NOTHING = { sent: null, chosen: null, unclear: null }
  const TRANSFER = { sent: 'transfer', chosen: 'transfer', unclear: null } as const

  it('says that a transfer was not made when the content was there already', () => {
    const plain = restoreErrorMessage(current)
    expect(failedRestoreMessage(current, NOTHING, false)).toBe(plain)
    expect(failedRestoreMessage(current, { ...TRANSFER, sent: 'rename' }, false)).toBe(plain)
    expect(failedRestoreMessage(current, TRANSFER, false)).toBe(
      `${plain} Lựa chọn “Giao cho khách khác” chưa được thực hiện. Mở mục Quyền truy cập; nếu trang chưa ở mức Riêng tư, đặt về Riêng tư ngay.`,
    )
    expect(failedRestoreMessage(current, TRANSFER, true)).toBe(
      `${plain} Lựa chọn “Giao cho khách khác” chưa được thực hiện.`,
    )
  })

  it('does not say so when the hub did it, or may have done it in an earlier attempt', () => {
    const given = failedRestoreMessage(new ApiError(409, 'already_current', [], null, 'done'), TRANSFER, false)
    expect(given).toContain('Dù vậy, hub đã làm theo lựa chọn “Giao cho khách khác”')
    expect(given).not.toContain('chưa được thực hiện')
    const check = 'Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.'
    for (const error of [current, lost]) {
      const text = failedRestoreMessage(error, { ...TRANSFER, unclear: 'transfer' }, false)
      expect(text).toBe(`${restoreErrorMessage(error)} ${check}`)
    }
  })
})

it('unclearAnswer finds the first answer that the hub may have used for the version', () => {
  const lost = new TypeError('Failed to fetch')
  const attempt = (given: Partial<RestoreAttempt>): RestoreAttempt => ({
    ...{ version: 'a', sent: 'transfer', status: 'error', error: lost },
    ...given,
  })
  expect(unclearAnswer([], 'a')).toBeNull()
  expect(unclearAnswer([attempt({}), attempt({ sent: 'rename' })], 'a')).toBe('transfer')
  // Not the ones for another version, without an answer, still running or clearly refused.
  const others = [{ version: 'b' }, { sent: null }, { status: 'pending' }, { error: new ApiError(409, 'head_moved') }]
  expect(unclearAnswer(others.map(attempt), 'a')).toBeNull()
  // A restore that was made ends the question, also one of another version.
  expect(unclearAnswer([attempt({}), attempt({ version: 'b', status: 'success' })], 'a')).toBeNull()
})

it('loadErrorMessage names what is missing', () => {
  expect(loadErrorMessage(new ApiError(404, 'not_found'), 'phiên bản này')).toBe(
    'Không tìm thấy phiên bản này trên GitHub.',
  )
  expect(loadErrorMessage(new Error('x'), 'danh sách file')).toBe('Không tải được danh sách file. Vui lòng thử lại.')
})
