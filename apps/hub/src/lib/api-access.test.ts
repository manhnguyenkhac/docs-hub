import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import {
  accessQuery,
  answerLost,
  errorText,
  NOT_SENT_TEXT,
  NotSent,
  OutcomeShown,
  OutcomeUnknown,
  readAccess,
  readSince,
  SecretNotShown,
  sendChecked,
  sendSecret,
  whenOnline,
} from './api-access'

afterEach(() => vi.unstubAllGlobals())

const lost = () => Promise.reject(new TypeError('Failed to fetch'))
const refused = () => Promise.reject(new ApiError(409, 'visibility_not_link'))
const unreadable = () => Promise.reject(new ApiError(500, 'http_500'))

describe('answerLost', () => {
  it('counts no answer, an unreadable one and a failure of the hub as maybe done', () => {
    expect(answerLost(new TypeError('Failed to fetch'))).toBe(true)
    expect(answerLost(new SyntaxError('Unexpected end of JSON input'))).toBe(true)
    expect(answerLost(new ApiError(500, 'internal_error'))).toBe(true)
    expect(answerLost(new ApiError(502, 'http_502'))).toBe(true)
  })

  it('counts a refusal of the hub as not done', () => {
    expect(answerLost(new ApiError(401, 'unauthorized'))).toBe(false)
    expect(answerLost(new ApiError(404, 'link_not_found'))).toBe(false)
    expect(answerLost(new ApiError(503, 'gate_not_configured'))).toBe(false)
  })
})

describe('sendChecked', () => {
  const made = (state: { level: string }) => (state.level === 'link' ? state : undefined)

  it('returns the answer when there is one', async () => {
    const read = () => Promise.reject(new Error('not read'))
    await expect(sendChecked(async () => ({ level: 'link' }), read, made)).resolves.toEqual({ level: 'link' })
  })

  it('counts a lost change as made when the state read again shows it', async () => {
    await expect(sendChecked(lost, async () => ({ level: 'link' }), made)).resolves.toEqual({ level: 'link' })
  })

  it('does not know when the state read again does not show it, or cannot be read', async () => {
    const notThere = sendChecked(unreadable, async () => ({ level: 'private' }), made)
    await expect(notThere).rejects.toBeInstanceOf(OutcomeUnknown)
    await expect(notThere).rejects.toMatchObject({ checked: true })
    await expect(sendChecked(lost, lost, made)).rejects.toMatchObject({ checked: false })
  })

  it('keeps a refusal without reading anything', async () => {
    let reads = 0
    const read = async () => {
      reads++
      return { level: 'link' }
    }
    await expect(sendChecked(refused, read, made)).rejects.toMatchObject({ code: 'visibility_not_link' })
    expect(reads).toBe(0)
  })
})

describe('sendSecret', () => {
  const before = new Set([1, 2])
  const madeSince = (ids: number[]) => ids.filter((id) => !before.has(id))

  it('names what a lost request made: it exists, but nobody has seen it', async () => {
    const error = await sendSecret(lost, async () => [3, 1, 2], madeSince).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SecretNotShown)
    expect((error as SecretNotShown).ids).toEqual([3])
  })

  it('does not know when nothing new is there, or the list cannot tell', async () => {
    await expect(sendSecret(lost, async () => [1, 2], madeSince)).rejects.toMatchObject({ checked: true })
    await expect(
      sendSecret(
        lost,
        async () => [3],
        () => null,
      ),
    ).rejects.toMatchObject({ checked: false })
    await expect(sendSecret(lost, lost, madeSince)).rejects.toMatchObject({ checked: false })
  })
})

describe('errorText', () => {
  it('never says that a change whose answer was lost was not made', () => {
    const checked = errorText(new OutcomeUnknown(true, null), 'Không gỡ được trang.', 'trang đã được gỡ chưa')
    expect(checked).toContain('không rõ trang đã được gỡ chưa')
    expect(checked).toContain('Lúc kiểm tra lại, hub chưa có thay đổi này')
    expect(checked).not.toContain('Không gỡ được')
    const unchecked = errorText(new OutcomeUnknown(false, null), 'Không gỡ được trang.', 'trang đã được gỡ chưa')
    // An installed app has no reload button: the section brings its own.
    expect(unchecked).toContain('Chưa kiểm tra lại được với hub: khi có mạng, bấm “Kiểm tra lại”')
    expect(unchecked).not.toContain('tải lại')
  })

  it('says that nothing was sent by a device without a network', () => {
    expect(errorText(new NotSent(), 'Không gỡ được trang.')).toBe(NOT_SENT_TEXT)
    expect(NOT_SENT_TEXT).toBe('Không có kết nối mạng, chưa gửi gì. Kiểm tra mạng rồi thử lại.')
  })

  it('asks to open docs-hub again, not "the page", when the session ended', () => {
    expect(errorText(new ApiError(401, 'unauthorized'), 'Không gỡ được trang.')).toBe(
      'Phiên đăng nhập đã hết hạn. Mở lại docs-hub để đăng nhập lại.',
    )
  })
})

describe('readSince', () => {
  it('stops pointing to a check once the state was read again after the change was sent', () => {
    const client = new QueryClient()
    const key = ['access', 'thu']
    const unchecked = new OutcomeUnknown(false, null)
    expect(readSince(client, key, unchecked, 1000)).toBe(unchecked)
    client.setQueryData(key, { visibility: 'link' }, { updatedAt: 900 })
    expect(readSince(client, key, unchecked, 1000)).toBe(unchecked)
    client.setQueryData(key, { visibility: 'private' }, { updatedAt: 1100 })
    const shown = readSince(client, key, unchecked, 1000)
    expect(shown).toBeInstanceOf(OutcomeShown)
    expect(errorText(shown, 'Không đổi được.', 'mức truy cập đã đổi chưa')).toBe(
      'Mất kết nối hoặc hub gặp lỗi trước khi trả lời nên không rõ mức truy cập đã đổi chưa. Hub đã được đọc lại sau đó: xem mục này trước khi thử lại.',
    )
    const checked = new OutcomeUnknown(true, null)
    expect(readSince(client, key, checked, 1000)).toBe(checked)
    client.clear()
  })
})

describe('whenOnline', () => {
  it('sends nothing without a network, and that counts as not done', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const send = vi.fn(async () => 'sent')
    const read = vi.fn(async () => 'state')
    await expect(whenOnline(send)).rejects.toBeInstanceOf(NotSent)
    await expect(sendChecked(send, read, () => 'made')).rejects.toBeInstanceOf(NotSent)
    await expect(sendSecret(send, read, () => [1])).rejects.toBeInstanceOf(NotSent)
    expect(send).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(answerLost(new NotSent())).toBe(false)
  })

  it('sends with a network', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    await expect(whenOnline(async () => 'sent')).resolves.toBe('sent')
  })

  it('explains a refusal and a request that failed before the hub', () => {
    expect(errorText(new ApiError(404, 'link_not_found'), 'Không thu hồi được link.')).toBe('Link này không còn.')
    expect(errorText(new ApiError(400, 'bad_request'), 'Không thu hồi được link.')).toBe(
      'Không thu hồi được link. Vui lòng thử lại.',
    )
  })
})

describe('readAccess', () => {
  it('asks the hub again instead of joining a read that left before the change', async () => {
    const answers: ((visibility: string) => void)[] = []
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((resolve) => {
          answers.push((visibility) =>
            resolve(Response.json({ slug: 'thu', visibility, hasPassword: false, links: [] })),
          )
        }),
    )
    const client = new QueryClient()
    // A refetch on focus, on its way while the change is made.
    const older = client.fetchQuery(accessQuery('thu')).catch(() => null)
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    const now = readAccess(client, 'thu')
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[0]?.('private')
    answers[1]?.('link')
    await expect(now).resolves.toMatchObject({ visibility: 'link' })
    await older
    expect(client.getQueryData(accessQuery('thu').queryKey)).toMatchObject({ visibility: 'link' })
    client.clear()
  })
})
