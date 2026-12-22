import { PublishError } from '@docs-hub/shared'
import { expect, it } from 'vitest'
import { ApiError } from './api'
import { NotSent } from './api-access'
import { errorCode, errorMessage, failureMessage, publishErrorCode } from './publish-errors'
import { restoreErrorMessage, restoreUnclear } from './versions/errors'

it('has Vietnamese text for every code of the publish and metadata API', () => {
  // packages/shared: publish.ts, versions.ts and the codes publishPage makes itself.
  const codes =
    'bad_request invalid_site slug_taken page_not_found page_changed head_moved commit_refused unknown_blob github_not_configured github_error github_busy aborted network blob_mismatch file_too_large copies_deletion_required too_many_exclusions'
  for (const code of codes.split(' ')) expect(errorMessage(code)).not.toContain('mã')
  expect(errorMessage('http_418')).toBe('Có lỗi (mã http_418). Vui lòng thử lại.')
})

it('reads the code of each kind of failure', () => {
  expect(errorCode(new PublishError('slug_taken', 409))).toBe('slug_taken')
  expect(errorCode(new ApiError(503, 'github_not_configured'))).toBe('github_not_configured')
  expect(errorCode(new TypeError('Failed to fetch'))).toBe('network')
  expect(errorCode(new DOMException('gone', 'NotReadableError'))).toBe('unreadable_file')
  expect(errorCode(new Error('x'))).toBe('unknown')
})

it('names what the hub found wrong with the files', () => {
  const problem = { code: 'entry_missing', path: 'a.html' } as const
  const text = 'Không có file mở đầu tiên "a.html" (phân biệt hoa thường).'
  expect(failureMessage(new ApiError(400, 'invalid_site', [problem]))).toBe(`Máy chủ chưa nhận: ${text}`)
  expect(failureMessage(new PublishError('invalid_site', 400, [problem]))).toBe(`Máy chủ chưa nhận: ${text}`)
  expect(failureMessage(new ApiError(400, 'invalid_site', Array(7).fill(problem)))).toMatch(/ … và 2 lỗi khác\.$/)
  // A rule this copy of the app does not know yet, and an answer without problems.
  const unknown = { code: 'new_rule' } as unknown as typeof problem
  expect(failureMessage(new ApiError(400, 'invalid_site', [unknown]))).toBe(errorMessage('invalid_site'))
  expect(failureMessage(new ApiError(409, 'page_changed'))).toBe(errorMessage('page_changed'))
})

it('does not claim that nothing happened when the answer to the commit got lost', () => {
  expect(publishErrorCode(new PublishError('network'), 'upload')).toBe('network')
  expect(publishErrorCode(new PublishError('network'), 'commit')).toBe('commit_unknown')
  expect(publishErrorCode(new PublishError('bad_response'), 'commit')).toBe('commit_unknown')
  expect(publishErrorCode(new PublishError('http_502', 502), 'commit')).toBe('commit_unknown')
  expect(publishErrorCode(new PublishError('internal_error', 500), 'commit')).toBe('commit_unknown')
  expect(publishErrorCode(new SyntaxError('not JSON'), 'commit')).toBe('commit_unknown')
  expect(publishErrorCode(new PublishError('http_502', 502), 'upload')).toBe('http_502')
  // The hub could not find out whether `main` moved. While files are sent there is no commit yet.
  expect(publishErrorCode(new PublishError('github_error', 502), 'commit')).toBe('commit_unknown')
  expect(publishErrorCode(new PublishError('github_error', 502), 'upload')).toBe('github_error')
  expect(publishErrorCode(new PublishError('head_moved', 409), 'commit')).toBe('head_moved')
})

it('says that nothing was sent when the device had no network, in every phase', () => {
  const offline = new NotSent()
  expect(errorCode(offline)).toBe('not_sent')
  expect(publishErrorCode(offline, 'commit')).toBe('not_sent')
  expect(failureMessage(offline)).toBe('Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.')
  expect(restoreErrorMessage(offline)).toBe('Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.')
  expect(restoreUnclear(offline)).toBe(false)
  expect(restoreUnclear(new TypeError('Failed to fetch'))).toBe(true)
})

it('does not say that nothing was sent when the network went away after the files', () => {
  const stopped = new PublishError('not_committed')
  expect(publishErrorCode(stopped, 'commit')).toBe('not_committed')
  expect(failureMessage(stopped)).toBe('Mất mạng sau khi gửi file nên chưa đăng gì. Kiểm tra mạng rồi thử lại.')
})
