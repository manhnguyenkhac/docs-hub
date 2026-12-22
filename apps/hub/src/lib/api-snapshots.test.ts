import { type PageSnapshot, sha256Hex } from '@docs-hub/shared'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { ChecksumError } from './api-backup'
import { downloadSnapshot, reuseSnapshot, snapshotErrorText, snapshotFileName, snapshotsQuery } from './api-snapshots'

const signal = new AbortController().signal
const PIECES = ['{"v":1,"ghiChú":"Đã kiểm ', 'tra ổ đĩa 💾"}']

/** What each path of the hub answers. */
let answers: Record<string, () => Response | Promise<Response>>

beforeEach(() => {
  answers = {}
  vi.stubGlobal('fetch', async (path: string) => {
    return answers[path]?.() ?? Response.json({ error: { code: 'snapshot_not_found' } }, { status: 404 })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function copy(fields: Partial<PageSnapshot> = {}): Promise<PageSnapshot> {
  const payload = PIECES.join('')
  return {
    id: 7,
    createdAt: '2026-12-12T20:00:00.000Z',
    receivedAt: '2026-12-12T20:05:00.000Z',
    size: new TextEncoder().encode(payload).length,
    checksum: await sha256Hex(payload),
    chunks: PIECES.length,
    device: '7f3b21aa',
    current: false,
    backedUp: false,
    ...fields,
  }
}

const servePieces = (pieces: string[]) => {
  for (const [idx, piece] of pieces.entries()) {
    answers[`/api/backup/snapshots/7/chunks/${idx}`] = () => new Response(piece)
  }
}

describe('downloadSnapshot', () => {
  it('joins the pieces into exactly what the device saved, in a file no browser shows', async () => {
    servePieces(PIECES)
    const snapshot = await copy()
    const progress: number[] = []
    const file = await downloadSnapshot(snapshot, (bytes) => progress.push(bytes), signal)
    expect(await file.text()).toBe(PIECES.join(''))
    expect(file.type).toBe('application/octet-stream')
    expect(progress).toEqual([new TextEncoder().encode(PIECES[0]).length, snapshot.size])
  })

  it.each([
    ['changed', ['{"v":1,"ghiChú":"Đã kiểm ', 'tra ổ đĩa 📀"}']],
    ['too short', ['{"v":1,"ghiChú":"Đã kiểm ', 'tra"}']],
    ['too long', [...PIECES.slice(0, 1), `${PIECES[1]}}`]],
  ])('gives no file when the data arrives %s', async (_case, received) => {
    servePieces(received)
    const failure = await downloadSnapshot(await copy(), () => {}, signal).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ChecksumError)
    expect(snapshotErrorText(failure, 'Không tải được bản này.')).toBe(
      'Dữ liệu tải về không khớp mã kiểm tra nên không tạo file. Vui lòng thử lại.',
    )
  })

  it('says so when the copy was pruned meanwhile', async () => {
    const failure = await downloadSnapshot(await copy(), () => {}, signal).catch((error: unknown) => error)
    expect(failure).toEqual(new ApiError(404, 'snapshot_not_found'))
    expect(snapshotErrorText(failure, 'Không tải được bản này.')).toBe(
      'Không tải được bản này. Bản này vừa được dọn đi để nhường chỗ cho bản mới hơn.',
    )
  })
})

it('keeps the list after the change although an older answer arrives later', async () => {
  const queryClient = new QueryClient()
  const before = { sync: true, snapshots: [await copy({ id: 9, current: true }), await copy()] }
  const after = { sync: true, snapshots: [await copy({ current: true }), await copy({ id: 9 })] }
  let answerOld = (_response: Response) => {}
  answers['/api/pages/so-tay/snapshots'] = () => new Promise((resolve) => (answerOld = resolve))
  answers['/api/pages/so-tay/snapshots/7/use'] = () => Response.json(after)

  const loading = queryClient.fetchQuery(snapshotsQuery('so-tay')).catch(() => {})
  await reuseSnapshot(queryClient, 'so-tay', 7)
  answerOld(Response.json(before))
  await loading

  expect(queryClient.getQueryData(snapshotsQuery('so-tay').queryKey)).toEqual(after)
})

describe('reuseSnapshot with a lost answer', () => {
  const LIST = '/api/pages/so-tay/snapshots'
  const USE = `${LIST}/7/use`

  it('counts the copy as in use when the list read again says so', async () => {
    const queryClient = new QueryClient()
    const after = { sync: true, snapshots: [await copy({ current: true }), await copy({ id: 9 })] }
    answers[USE] = () => Promise.reject(new TypeError('Failed to fetch'))
    answers[LIST] = () => Response.json(after)
    await reuseSnapshot(queryClient, 'so-tay', 7)
    expect(queryClient.getQueryData(snapshotsQuery('so-tay').queryKey)).toEqual(after)
  })

  it('does not know when the list read again has another copy in use, or cannot be read', async () => {
    const queryClient = new QueryClient()
    const before = { sync: true, snapshots: [await copy({ id: 9, current: true }), await copy()] }
    answers[USE] = () => Response.json({ error: { code: 'internal_error' } }, { status: 500 })
    answers[LIST] = () => Response.json(before)
    await expect(reuseSnapshot(queryClient, 'so-tay', 7)).rejects.toMatchObject({
      name: 'OutcomeUnknown',
      checked: true,
    })
    answers[LIST] = () => Response.json({ error: { code: 'page_not_found' } }, { status: 404 })
    await expect(reuseSnapshot(queryClient, 'so-tay', 7)).rejects.toMatchObject({
      name: 'OutcomeUnknown',
      checked: false,
    })
  })

  it('sends nothing without a network', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const sent = vi.fn(() => Response.json({}))
    answers[USE] = sent
    await expect(reuseSnapshot(new QueryClient(), 'so-tay', 7)).rejects.toMatchObject({ name: 'NotSent' })
    expect(sent).not.toHaveBeenCalled()
  })
})

it('snapshotFileName carries the page and the Vietnamese time of arrival', async () => {
  expect(snapshotFileName('so-tay', await copy())).toBe('so-tay-du-lieu-2026-12-13-03h05.json')
})
