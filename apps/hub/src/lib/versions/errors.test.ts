import { describe, expect, it } from 'vitest'
import { ApiError } from '../api'
import { loadErrorMessage, restoreErrorMessage } from './errors'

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
})

it('loadErrorMessage names what is missing', () => {
  expect(loadErrorMessage(new ApiError(404, 'not_found'), 'phiên bản này')).toBe(
    'Không tìm thấy phiên bản này trên GitHub.',
  )
  expect(loadErrorMessage(new Error('x'), 'danh sách file')).toBe('Không tải được danh sách file. Vui lòng thử lại.')
})
