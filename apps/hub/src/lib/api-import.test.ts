import type { PageSnapshot, PageSnapshots, SnapshotImportRules } from '@docs-hub/shared'
import { excludeFingerprint, sha256Hex, snapshotManifest } from '@docs-hub/shared'
import { QueryClient } from '@tanstack/react-query'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SYNC_META_HEADER, SYNC_PAGE_BUDGET_BYTES, type SyncUploadMeta } from '../../../gate/src/sync-protocol'
import { ApiError } from './api'
import { NotSent, OutcomeUnknown } from './api-access'
import {
  importCopy,
  importErrorText,
  makesRoom,
  mustReadAgain,
  newUpload,
  openBackup,
  ownerDoubt,
  sendErrorText,
} from './api-import'
import { snapshotsQuery } from './api-snapshots'
import { type BackupCopy, BackupFileError, type BackupQuestion, readBackup } from './backup-file'

const PATH = '/api/pages/so-tay/snapshots/import'
const RULES: SnapshotImportRules = { excluded: ['localStorage:pin'], reset: 4, customer: 'Khách A' }
const SAVED: PageSnapshots = { sync: true, snapshots: [] }
const manifest = snapshotManifest(
  'so-tay',
  { id: 7, createdAt: '2026-12-13T01:00:00.000Z', size: 3, checksum: 'abc', deviceId: 'may-tinh' },
  1,
  ['payload.json'],
  'Khách A',
)
const COPY: BackupCopy = {
  manifest,
  size: 3,
  checksum: 'abc',
  chunks: ['a', 'b', 'c'].map((text) => ({ bytes: new Blob([text]), checksum: `sum-${text}` })),
  dropped: [],
}

interface Sent {
  method: string
  meta: SyncUploadMeta
  body: string
}
let sent: Sent[]
/** Answers of the hub to the requests in turn; after them it takes everything. */
let answers: (Response | Error)[]
/** The list when it is read again. */
let list: () => Response

const refuse = (status: number, code: string) => Response.json({ error: { code } }, { status })

beforeEach(() => {
  sent = []
  answers = []
  list = () => Response.json(SAVED)
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/pages/so-tay/snapshots') return list()
    expect(path).toBe(PATH)
    if (!init.method) return Response.json(RULES)
    const meta = JSON.parse(new Headers(init.headers).get(SYNC_META_HEADER) ?? '') as SyncUploadMeta
    sent.push({ method: init.method, meta, body: await new Response(init.body).text() })
    const answer = answers.shift()
    if (answer instanceof Error) throw answer
    return answer ?? Response.json({ received: meta.idx }, { status: meta.idx + 1 < meta.count ? 202 : 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('importCopy', () => {
  const current = { id: 9 } as PageSnapshot
  const start = (upload = newUpload(current), rules = RULES) => {
    const queryClient = new QueryClient()
    const shares: number[] = []
    const done = importCopy(queryClient, 'so-tay', { copy: COPY, rules, upload }, (share) => shares.push(share))
    return { done, upload, shares, shown: () => queryClient.getQueryData(snapshotsQuery('so-tay').queryKey) }
  }

  it('sends the pieces in order and shows the list read after them', async () => {
    const { done, upload, shares, shown } = start()
    await done
    expect(sent.map(({ method, body }) => method + body)).toEqual(['POSTa', 'POSTb', 'POSTc'])
    expect(sent.map(({ meta }) => meta)).toEqual(
      COPY.chunks.map(({ checksum }, idx) => ({
        ...{ v: 1, upload: upload.id, idx, count: 3, size: 3, checksum: 'abc', chunkSize: 1, chunkChecksum: checksum },
        ...{ baseVersion: 9, reset: 4 },
        exclude: expect.any(String),
      })),
    )
    expect(sent[0]?.meta.exclude).toBe(await excludeFingerprint(RULES.excluded))
    expect(shares).toEqual([0, 1 / 3, 2 / 3])
    expect(shown()).toEqual(SAVED)
  })

  it('names no list of exclusions for a page without one, and no copy to replace when there is none', async () => {
    await start(newUpload(undefined), { ...RULES, excluded: [] }).done
    expect(sent[0]?.meta).not.toHaveProperty('exclude')
    expect(sent[0]?.meta.baseVersion).toBeNull()
  })

  it.each([
    ['the connection was lost', new TypeError('Failed to fetch')],
    ['the hub was busy', refuse(503, 'busy')],
  ])('goes on with the same piece after %s', async (_, answer) => {
    answers = [Response.json({ received: 0 }, { status: 202 }), answer]
    const first = start()
    await expect(first.done).rejects.toThrow()
    expect(first.shown()).toBeUndefined()
    await start(first.upload).done
    expect(sent.map(({ body }) => body).join('')).toBe('abbc')
    expect(new Set(sent.map(({ meta }) => meta.upload)).size).toBe(1)
  })

  describe('when the answer to the last piece is lost', () => {
    const received = () => Response.json({ received: 0 }, { status: 202 })
    const copy = { id: 20, createdAt: '2026-12-13T01:00:00.000Z', receivedAt: '2026-12-13T01:00:00.000Z', size: 3 }
    const stored = { ...copy, checksum: COPY.checksum, chunks: 3, device: '00000000', current: true, backedUp: false }
    const newer = { ...stored, id: 21, checksum: 'def', device: '7f3b21aa' }
    beforeEach(() => {
      answers = [received(), received(), refuse(500, 'internal_error')]
    })

    it('finds in the list that the copy is in use, or that a device has sent a newer one', async () => {
      list = () => Response.json({ sync: true, snapshots: [stored] })
      expect(await start().done).toBe(true)
      answers = [received(), received(), new TypeError('Failed to fetch')]
      list = () => Response.json({ sync: true, snapshots: [newer, { ...stored, current: false }] })
      expect(await start().done).toBe(false)
    })

    it('says that it is not known, and goes on with the last piece', async () => {
      const first = start()
      await expect(first.done).rejects.toEqual(new OutcomeUnknown(true, expect.anything()))
      await start(first.upload).done
      expect(sent.map(({ body }) => body).join('')).toBe('abcc')
      answers = [received(), received(), refuse(500, 'internal_error')]
      list = () => refuse(404, 'page_not_found')
      await expect(start().done).rejects.toMatchObject({ checked: false })
    })
  })

  it('says that it is not known when the list cannot be read, and only reads it on the next try', async () => {
    list = () => refuse(500, 'internal_error')
    const first = start()
    await expect(first.done).rejects.toMatchObject({ checked: false })
    list = () => Response.json(SAVED)
    await start(first.upload).done
    expect(sent.map(({ body }) => body).join('')).toBe('abc')
  })

  it('starts over with another upload after a refusal', async () => {
    answers = [Response.json({ received: 0 }, { status: 202 }), refuse(409, 'unknown_upload')]
    const first = start()
    await expect(first.done).rejects.toThrow('unknown_upload')
    await start(first.upload).done
    expect(sent.map(({ body }) => body).join('')).toBe('ababc')
    expect(new Set(sent.map(({ meta }) => meta.upload)).size).toBe(2)
  })
})

describe('openBackup', () => {
  /** Runs the code of the worker in place. */
  class InPlace {
    onmessage?: (event: { data: unknown }) => void
    terminate() {}
    async postMessage(question: BackupQuestion) {
      this.onmessage?.({ data: await readBackup(question) })
    }
  }
  const zipOf = async (slug: string) => {
    const payload = JSON.stringify({
      v: 1,
      localStorage: [
        ['a', '1'],
        ['pin', '1234'],
      ],
      indexedDB: [],
    })
    const own = { ...manifest, slug, size: payload.length, checksum: await sha256Hex(payload) }
    const files = { 's/manifest.json': strToU8(JSON.stringify(own)), 's/payload.json': strToU8(payload) }
    return new File([zipSync(files) as Uint8Array<ArrayBuffer>], 'a.zip')
  }
  const open = (file: File) => openBackup('so-tay', [file], new AbortController().signal)
  beforeEach(() => vi.stubGlobal('Worker', InPlace))

  it('reads the file with the rules the hub has now', async () => {
    const { copies, rules } = await open(await zipOf('so-tay'))
    expect(rules).toEqual(RULES)
    expect(copies).toMatchObject([{ manifest: { slug: 'so-tay' }, dropped: ['localStorage:pin'] }])
    expect(sent).toEqual([])
  })

  it('fails with the reason of the file, or of the hub', async () => {
    await expect(open(await zipOf('cai-dat'))).rejects.toEqual(new BackupFileError('other_page'))
    vi.stubGlobal('fetch', async () => refuse(409, 'sync_off'))
    await expect(open(await zipOf('so-tay'))).rejects.toMatchObject({ code: 'sync_off' })
  })
})

it('doubts data that may be of a former customer', () => {
  expect(ownerDoubt(manifest, RULES)).toBeNull()
  expect(ownerDoubt({ ...manifest, customer: null }, { ...RULES, customer: null })).toBeNull()
  expect(ownerDoubt({ ...manifest, customer: 'Khách B' }, RULES)).toBe('other')
  expect(ownerDoubt({ ...manifest, customer: null }, RULES)).toBe('other')
  expect(ownerDoubt(manifest, { ...RULES, customer: null })).toBe('other')
  // Given away and back again.
  expect(ownerDoubt({ ...manifest, id: 4 }, RULES)).toBe('earlier')
  const { customer: _, ...old } = manifest
  expect(ownerDoubt(old, RULES)).toBe('unknown')
  expect(ownerDoubt({ ...old, id: 4 }, RULES)).toBe('earlier')
})

it('says in Vietnamese why the hub refused, and when the file must be picked again', () => {
  const text = (code: string, status = 409) => importErrorText(new ApiError(status, code), 'Không nạp được.')
  expect(text('sync_off')).toContain('Bật đồng bộ')
  expect(text('daily_limit', 429)).toContain('07:00')
  expect(text('page_gone')).toBe('Trang đã được gỡ. Đặt trang trở lại trước.')
  expect(text('busy', 503)).toBe('Không nạp được. Vui lòng thử lại.')
  expect(['exclude_changed', 'page_reset', 'busy'].map((code) => mustReadAgain(new ApiError(409, code)))).toEqual([
    true,
    true,
    false,
  ])
  expect(mustReadAgain(new TypeError('x'))).toBe(false)
})

it('knows when the first piece costs the page its oldest copies', () => {
  const kept = [{ size: SYNC_PAGE_BUDGET_BYTES - 10 }, { size: 7 }] as PageSnapshot[]
  expect(makesRoom(kept, { size: 3 })).toBe(false)
  expect(makesRoom(kept, { size: 4 })).toBe(true)
  expect(makesRoom([], { size: 20_000_000 })).toBe(false)
})

it('says after a failure what is still true, also when older copies may be gone', () => {
  const gone = 'Các bản cũ nhất của trang có thể đã bị xoá để nhường chỗ.'
  const text = (error: unknown, share: number, isOverBudget = true) => sendErrorText(error, { share, isOverBudget })
  const failed = new ApiError(500, 'internal_error')
  expect(text(failed, 0.5, false)).toBe(
    'Không nạp được bản này. Các thiết bị vẫn dùng dữ liệu như trước. Vui lòng thử lại.',
  )
  expect(text(failed, 0.5)).toBe(`${text(failed, 0.5, false)} ${gone}`)
  // The answer to the first piece is missing: it may have been stored.
  expect(text(failed, 0)).toContain(gone)
  expect(text(new TypeError('Failed to fetch'), 0)).toContain(gone)
  // Nothing was stored.
  expect(text(new NotSent(), 0)).not.toContain(gone)
  expect(text(new ApiError(507, 'no_space'), 0)).not.toContain(gone)
  expect(text(new ApiError(409, 'page_reset'), 0)).not.toContain(gone)
  expect(text(new ApiError(409, 'page_reset'), 0.5)).toContain(gone)
})
