import { describe, expect, it } from 'vitest'
import { ApiError } from '../api'
import { leftRestoreMessage, loadErrorMessage, restoreErrorMessage } from './errors'

describe('restoreErrorMessage', () => {
  it('has its own text for every documented error', () => {
    const messages = [
      new ApiError(404, 'version_not_found'),
      new ApiError(409, 'already_current'),
      new ApiError(409, 'invalid_version'),
      new ApiError(409, 'head_moved'),
      new ApiError(409, 'commit_refused'),
      new ApiError(409, 'customer_change_required'),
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

it('says what a restore that nobody watched means for the access', () => {
  const current = new ApiError(409, 'already_current')
  const plain = restoreErrorMessage(current)
  expect(leftRestoreMessage(current, null, false)).toBe(plain)
  expect(leftRestoreMessage(current, 'rename', false)).toBe(plain)
  expect(leftRestoreMessage(current, 'transfer', false)).toBe(
    `${plain} Lựa chọn “Giao cho khách khác” chưa được thực hiện. Mở mục Quyền truy cập; nếu trang chưa ở mức Riêng tư, đặt về Riêng tư ngay.`,
  )
  expect(leftRestoreMessage(current, 'transfer', true)).toBe(
    `${plain} Lựa chọn “Giao cho khách khác” chưa được thực hiện.`,
  )
  const lost = new TypeError('Failed to fetch')
  expect(leftRestoreMessage(lost, 'transfer', false)).toBe(
    `${restoreErrorMessage(lost)} Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.`,
  )
})

it('loadErrorMessage names what is missing', () => {
  expect(loadErrorMessage(new ApiError(404, 'not_found'), 'phiên bản này')).toBe(
    'Không tìm thấy phiên bản này trên GitHub.',
  )
  expect(loadErrorMessage(new Error('x'), 'danh sách file')).toBe('Không tải được danh sách file. Vui lòng thử lại.')
})
