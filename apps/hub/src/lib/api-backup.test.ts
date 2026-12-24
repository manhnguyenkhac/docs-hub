import { type BackupResponse, sha256Hex } from '@docs-hub/shared'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { type BackupProgress, backupFileName, buildBackup, INCOMPLETE_FILE } from './api-backup'

const CATALOG = { pages: [{ slug: 'so-tay', title: 'Sổ tay', customer: 'Khách A' }] }
const ACCESS = { pages: [{ slug: 'so-tay', visibility: 'private' as const, hasPassword: false, links: [] }] }
const utf8 = (text: string) => new TextEncoder().encode(text)
const signal = new AbortController().signal

/** What each path of the hub answers; a function may change its mind. */
let answers: Record<string, () => Response>

/** A page whose payload the hub hands out as `pieces`. */
async function page(slug: string, id: number, pieces: string[]) {
  const payload = pieces.join('')
  for (const [idx, piece] of pieces.entries()) {
    answers[`/api/backup/snapshots/${id}/chunks/${idx}`] = () => new Response(utf8(piece))
  }
  const snapshot = {
    id,
    createdAt: '2026-12-13T01:00:00.000Z',
    size: utf8(payload).length,
    checksum: await sha256Hex(payload),
    deviceId: 'may-tinh',
    chunks: pieces.length,
    backedUpAt: null,
  }
  return { slug, title: `Trang ${slug}`, snapshot, lastBackupAt: null }
}

const serve = (pages: BackupResponse['pages']) => {
  answers['/api/backup'] = () => Response.json({ pages, access: ACCESS })
  answers['/api/pages'] = () => Response.json(CATALOG)
}

beforeEach(() => {
  answers = {}
  vi.stubGlobal('fetch', async (path: string) => {
    return answers[path]?.() ?? Response.json({ error: { code: 'snapshot_not_found' } }, { status: 404 })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const unzip = async (blob: Blob | null) => {
  const files = unzipSync(new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer()))
  return Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, strFromU8(bytes)]))
}

describe('buildBackup', () => {
  it('zips every payload as it was saved, with its manifest, the access settings and the catalog', async () => {
    // More than is compressed at a time.
    const long = ['{"v":1,"ghiChú":"Đã kiểm ', 'tra ổ đĩa 💾 '.repeat(120_000), '', '"}']
    const first = await page('so-tay', 7, long)
    const second = await page('cai-dat', 9, ['{"v":1,"localStorage":[]}'])
    serve([first, second])
    const steps: BackupProgress[] = []

    const { file, missing, pagesTotal } = await buildBackup((step) => steps.push(step), signal)

    expect({ missing, pagesTotal }).toEqual({ missing: [], pagesTotal: 2 })
    const files = await unzip(file)
    expect(Object.keys(files).sort()).toEqual([
      'access.json',
      'catalog.json',
      'snapshots/cai-dat/manifest.json',
      'snapshots/cai-dat/payload.json',
      'snapshots/so-tay/manifest.json',
      'snapshots/so-tay/payload.json',
    ])
    expect(files['snapshots/so-tay/payload.json'] === long.join('')).toBe(true)
    expect(JSON.parse(files['snapshots/so-tay/manifest.json'] ?? '')).toEqual({
      slug: 'so-tay',
      id: 7,
      createdAt: '2026-12-13T01:00:00.000Z',
      size: first.snapshot.size,
      checksum: first.snapshot.checksum,
      deviceId: 'may-tinh',
      payloadVersion: 1,
      files: ['payload.json'],
      customer: 'Khách A',
    })
    // Not in the catalog: nobody knows whose it was.
    expect(JSON.parse(files['snapshots/cai-dat/manifest.json'] ?? '')).not.toHaveProperty('customer')
    expect(JSON.parse(files['access.json'] ?? '')).toEqual(ACCESS)
    expect(JSON.parse(files['catalog.json'] ?? '')).toEqual(CATALOG.pages)
    const bytesTotal = first.snapshot.size + second.snapshot.size
    expect(steps[0]).toEqual({ pagesDone: 0, pagesTotal: 2, bytesDone: 0, bytesTotal })
    expect(steps.at(-1)).toEqual({ pagesDone: 2, pagesTotal: 2, bytesDone: bytesTotal, bytesTotal })
  })

  const status = (code: number, error: string) => () => Response.json({ error: { code: error } }, { status: code })
  it.each([
    ['arrives changed', () => new Response('{"v":2,"a":1}'), 'Dữ liệu tải về không khớp mã kiểm tra.'],
    ['arrives too short', () => new Response('{"v":1,"a":'), 'Dữ liệu tải về không khớp mã kiểm tra.'],
    ['arrives too long', () => new Response('{"v":1,"a":1}}'), 'Dữ liệu tải về không khớp mã kiểm tra.'],
    ['was pruned meanwhile', status(404, 'snapshot_not_found'), 'Vừa được thay bằng bản mới hơn.'],
    ['is refused by the hub', status(500, 'internal_error'), 'Không tải được. Vui lòng thử lại.'],
    [
      'meets no network',
      () => {
        throw new TypeError('Failed to fetch')
      },
      'Không có kết nối mạng. Kiểm tra mạng rồi thử lại.',
    ],
  ])('leaves out and names a page whose data %s, and keeps the others', async (_case, answer, reason) => {
    const pages = [
      await page('cai-dat', 9, ['{"v":1}']),
      await page('so-tay', 7, ['{"v":1,"a":1}']),
      await page('kho', 8, ['{"v":1,"b":2}']),
    ]
    answers['/api/backup/snapshots/7/chunks/0'] = answer
    serve(pages)
    const steps: BackupProgress[] = []

    const { file, missing, pagesTotal } = await buildBackup((step) => steps.push(step), signal)

    expect({ missing, pagesTotal }).toEqual({
      missing: [{ slug: 'so-tay', title: 'Trang so-tay', reason }],
      pagesTotal: 3,
    })
    const files = await unzip(file)
    expect(Object.keys(files).sort()).toEqual([
      INCOMPLETE_FILE,
      'access.json',
      'catalog.json',
      'snapshots/cai-dat/manifest.json',
      'snapshots/cai-dat/payload.json',
      'snapshots/kho/manifest.json',
      'snapshots/kho/payload.json',
    ])
    expect(files['snapshots/kho/payload.json']).toBe('{"v":1,"b":2}')
    expect(files[INCOMPLETE_FILE]).toContain('chưa đầy đủ: thiếu dữ liệu ứng dụng của 1/3 trang.')
    expect(files[INCOMPLETE_FILE]).toContain(`- Trang so-tay (so-tay): ${reason}\n`)
    const bytesTotal = pages.reduce((sum, { snapshot }) => sum + snapshot.size, 0)
    expect(steps.at(-1)).toEqual({ pagesDone: 3, pagesTotal: 3, bytesDone: bytesTotal, bytesTotal })
  })

  it('makes no file when the data of every page is missing', async () => {
    serve([await page('cai-dat', 9, ['{}']), await page('so-tay', 7, ['{}'])])
    answers['/api/backup/snapshots/9/chunks/0'] = status(500, 'internal_error')
    answers['/api/backup/snapshots/7/chunks/0'] = () => new Response('[]')
    const { file, missing } = await buildBackup(() => {}, signal)
    expect(file).toBeNull()
    expect(missing.map(({ slug }) => slug)).toEqual(['cai-dat', 'so-tay'])
  })

  it('stops, instead of leaving pages out, when the screen is left', async () => {
    const controller = new AbortController()
    serve([await page('cai-dat', 9, ['{}']), await page('so-tay', 7, ['{}'])])
    let asked = 0
    answers['/api/backup/snapshots/9/chunks/0'] = () => {
      controller.abort()
      throw controller.signal.reason
    }
    answers['/api/backup/snapshots/7/chunks/0'] = () => {
      asked += 1
      return new Response('{}')
    }
    await expect(buildBackup(() => {}, controller.signal)).rejects.toThrow(/abort/i)
    expect(asked).toBe(0)
  })

  it('makes no file when the screen is left after the last page', async () => {
    const controller = new AbortController()
    serve([await page('so-tay', 7, ['{}'])])
    const onProgress = ({ pagesDone }: BackupProgress) => pagesDone === 1 && controller.abort()
    await expect(buildBackup(onProgress, controller.signal)).rejects.toThrow(/abort/i)
  })

  it('fails when the list of pages or the catalog does not arrive', async () => {
    serve([await page('so-tay', 7, ['{}'])])
    answers['/api/pages'] = status(500, 'internal_error')
    await expect(buildBackup(() => {}, signal)).rejects.toEqual(new ApiError(500, 'internal_error'))
  })

  it('works without any snapshot', async () => {
    serve([])
    const { file, missing } = await buildBackup(() => {}, signal)
    expect(Object.keys(await unzip(file))).toEqual(['access.json', 'catalog.json'])
    expect(missing).toEqual([])
  })
})

it('backupFileName carries the date and tells an incomplete backup', () => {
  expect(backupFileName(new Date(2026, 0, 5, 23, 59), true)).toBe('docs-hub-backup-2026-01-05.zip')
  expect(backupFileName(new Date(2026, 0, 5, 23, 59), false)).toBe('docs-hub-backup-2026-01-05-chua-day-du.zip')
})
