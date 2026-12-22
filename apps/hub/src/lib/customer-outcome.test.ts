import { expect, it } from 'vitest'
import { accessResetText, catalogChange, unclearChangeText } from './customer-outcome'

it('says what became of the access from the answer of the hub', () => {
  expect(accessResetText('done', false)).toBe(
    'Quyền truy cập của trang về Riêng tư và dữ liệu ứng dụng đã lưu đã bị xoá; hãy đặt lại quyền nếu cần.',
  )
  expect(accessResetText('pending', false)).toBe(
    'Hub chưa đặt lại được quyền truy cập: mật khẩu và link chia sẻ của khách cũ có thể vẫn mở được trang. Mở mục Quyền truy cập và đặt trang về Riêng tư ngay.',
  )
  expect(accessResetText('unknown', false)).toBe(
    'Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.',
  )
})

it('speaks only of the saved data of a page that was taken down', () => {
  expect(accessResetText('done', true)).toBe('Dữ liệu ứng dụng đã lưu của trang đã bị xoá.')
  expect(accessResetText('pending', true)).toBe(
    'Hub chưa xoá được dữ liệu ứng dụng đã lưu của khách cũ; hub sẽ tự xoá sau ít phút.',
  )
  expect(accessResetText('unknown', true)).toBe('')
})

it('names the answer an unclear attempt sent when the owner has chosen another one since', () => {
  expect(unclearChangeText('transfer', 'rename', false, true)).toBe(
    'Hub đã dùng lựa chọn “Giao cho khách khác” của lần gửi trước, không phải lựa chọn đang chọn. Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.',
  )
  expect(unclearChangeText('rename', 'transfer', false, false)).toBe(
    'Nếu lần đó đã xong, hub đã dùng lựa chọn “Chỉ sửa tên khách” của lần gửi trước, không phải lựa chọn đang chọn. Quyền truy cập vẫn như cũ: nếu trang đã sang khách khác, mở mục Quyền truy cập và đặt trang về Riêng tư ngay.',
  )
  // The same answer, or no answer on the screen any more: only what to check.
  expect(unclearChangeText('transfer', 'transfer', false, true)).toBe(
    'Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.',
  )
  expect(unclearChangeText('rename', null, false, true)).toBe('')
  expect(unclearChangeText('rename', 'rename', false, true)).toBe('')
  // A page that was taken down has no access to check.
  expect(unclearChangeText('rename', 'transfer', true, true)).toBe(
    'Hub đã dùng lựa chọn “Chỉ sửa tên khách” của lần gửi trước, không phải lựa chọn đang chọn.',
  )
  expect(unclearChangeText('transfer', null, true, true)).toBe('')
})

it('shows the access in the catalog as the hub left it', () => {
  expect(catalogChange('transfer', 'pending')).toBe('rename')
  expect(catalogChange('rename', 'done')).toBe('transfer')
  expect(catalogChange('transfer')).toBe('transfer')
  expect(catalogChange(null)).toBeNull()
})
