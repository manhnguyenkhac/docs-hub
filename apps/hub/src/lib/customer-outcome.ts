import { type AccessReset, CUSTOMER_CHANGE_LABELS, type CustomerChange } from '@docs-hub/shared'

// What the screens say after a change of customer, from the hub's own answer (accessReset of CommitResponse) and from
// the answer that was sent, never from the answer that is on the screen now (D-67).

/** `unknown` when the answer of the hub was lost and only the saved page.json tells that the change went through. */
export type AccessOutcome = AccessReset | 'unknown'

/**
 * One or two sentences about the access and the saved app data of a page that the hub reset or had to reset. A page
 * that was taken down stays down (the screens say so themselves): only its saved data goes, now or a little later.
 */
export function accessResetText(outcome: AccessOutcome, gone: boolean): string {
  if (gone) {
    if (outcome === 'done') return 'Dữ liệu ứng dụng đã lưu của trang đã bị xoá.'
    if (outcome === 'pending') {
      return 'Hub chưa xoá được dữ liệu ứng dụng đã lưu của khách cũ; hub sẽ tự xoá sau ít phút.'
    }
    return ''
  }
  if (outcome === 'done') {
    return 'Quyền truy cập của trang về Riêng tư và dữ liệu ứng dụng đã lưu đã bị xoá; hãy đặt lại quyền nếu cần.'
  }
  if (outcome === 'pending') {
    return 'Hub chưa đặt lại được quyền truy cập: mật khẩu và link chia sẻ của khách cũ có thể vẫn mở được trang. Mở mục Quyền truy cập và đặt trang về Riêng tư ngay.'
  }
  return 'Mở mục Quyền truy cập để kiểm tra trang đã về Riêng tư; nếu chưa, đặt về Riêng tư ngay.'
}

/**
 * What the result of a publish says about the access of a page made now. Its address may have been an earlier page's:
 * when the hub could not reset what that page left yet, the new one is not private.
 */
export function newPageAccessText(accessReset?: AccessReset): string {
  if (accessReset === 'pending') {
    return 'Địa chỉ này từng thuộc một trang đã xoá và hub chưa đặt lại được quyền truy cập của trang đó: mật khẩu và link chia sẻ cũ có thể vẫn mở được trang mới. Mở mục Quyền truy cập và đặt trang về Riêng tư ngay.'
  }
  return 'Trang mới ở mức Riêng tư: chỉ mình bạn mở được cho tới khi bạn đổi quyền truy cập.'
}

/**
 * About an attempt whose answer was lost and that went through (`certain`) or probably did, with the answer `sent`:
 * which choice the hub used when the owner has picked another one since, and what to check under "Quyền truy cập".
 */
export function unclearChangeText(
  sent: CustomerChange,
  chosen: CustomerChange | null,
  gone: boolean,
  certain: boolean,
): string {
  const parts: string[] = []
  if (chosen !== null && chosen !== sent) {
    const choice = `lựa chọn “${CUSTOMER_CHANGE_LABELS[sent]}” của lần gửi trước, không phải lựa chọn đang chọn.`
    parts.push(certain ? `Hub đã dùng ${choice}` : `Nếu lần đó đã xong, hub đã dùng ${choice}`)
  }
  if (sent === 'transfer') parts.push(accessResetText('unknown', gone))
  else if (chosen === 'transfer' && !gone) {
    const what = 'nếu trang đã sang khách khác, mở mục Quyền truy cập và đặt trang về Riêng tư ngay.'
    parts.push(certain ? `Quyền truy cập vẫn như cũ: ${what}` : `Khi đó quyền truy cập vẫn như cũ: ${what}`)
  }
  return parts.filter(Boolean).join(' ')
}

/**
 * Added to the text of a failed publish, change of page.json or restore when the hub gave the page away before it
 * failed (`accessReset` of the error, D-67): the access is closed although the change may not be saved. Empty otherwise.
 */
export function givenAwayText(error: unknown): string {
  const done = typeof error === 'object' && error !== null && 'accessReset' in error && error.accessReset === 'done'
  if (!done) return ''
  return `Dù vậy, hub đã làm theo lựa chọn “${CUSTOMER_CHANGE_LABELS.transfer}”: mật khẩu và link chia sẻ cũ không còn mở được trang, dữ liệu ứng dụng đã lưu đã bị xoá. Hãy đặt lại quyền truy cập nếu cần.`
}

/** After a transfer that found its content on the page already: somebody else's change may have kept the access. */
export const notGivenAwayText = (gone: boolean) =>
  `Lựa chọn “${CUSTOMER_CHANGE_LABELS.transfer}” chưa được thực hiện.${gone ? '' : ' Mở mục Quyền truy cập; nếu trang chưa ở mức Riêng tư, đặt về Riêng tư ngay.'}`

/** A failure text with what the hub did to the access before it (givenAwayText). */
export const withGivenAway = (text: string, error: unknown) => [text, givenAwayText(error)].filter(Boolean).join(' ')

/**
 * The answer as the catalog on the screen should take it until it is read again: a reset that the hub did not do yet
 * keeps the access, a reset that it did makes the page private.
 */
export function catalogChange(change: CustomerChange | null, accessReset?: AccessReset): CustomerChange | null {
  if (accessReset === 'done') return 'transfer'
  if (accessReset === 'pending') return 'rename'
  return change
}
