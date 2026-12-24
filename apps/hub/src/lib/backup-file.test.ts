import { IMPORT_DEVICE_ID, type SnapshotManifest, sha256Hex, snapshotManifest } from '@docs-hub/shared'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { SYNC_CHUNK_MAX_BYTES, SYNC_MAX_CHUNKS, SYNC_MAX_PAYLOAD_BYTES } from '../../../gate/src/sync-protocol'
import {
  type BackupFileErrorCode,
  type BackupReply,
  backupFileErrorText,
  MAX_COPIES,
  PIECE_BYTES,
  readBackup,
} from './backup-file'

const DEVICE = '0c0f0e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00'
const database = (name: string) => ({
  name,
  version: 1,
  stores: [{ name: 'ghi', keyPath: 'id', autoIncrement: false, indexes: [], records: [[1, { id: 1, chữ: 'Đĩa' }]] }],
})
const payloadOf = (localStorage: [string, string][], ...databases: string[]) =>
  JSON.stringify({ v: 1, localStorage, indexedDB: databases.map(database) })
const NOTE = payloadOf([['ghi-chú', 'Đã kiểm tra ổ đĩa 💾']], 'nhat-ky')

async function manifestOf(slug: string, payload: string, change: Partial<SnapshotManifest> = {}) {
  const snapshot = {
    id: 7,
    createdAt: '2026-12-13T01:00:00.000Z',
    size: strToU8(payload).length,
    checksum: await sha256Hex(payload),
    deviceId: DEVICE,
  }
  return { ...snapshotManifest(slug, snapshot, 1, ['payload.json'], 'Khách A'), ...change }
}

/** A snapshot as "Tải bản sao lưu" zips it. */
async function folderOf(slug: string, payload: string, change?: Partial<SnapshotManifest>) {
  return {
    [`snapshots/${slug}/manifest.json`]: strToU8(JSON.stringify(await manifestOf(slug, payload, change))),
    [`snapshots/${slug}/payload.json`]: strToU8(payload),
  }
}

const zipOf = (files: Record<string, Uint8Array>, name = 'docs-hub-backup.zip') =>
  new File([zipSync(files) as Uint8Array<ArrayBuffer>], name)

const read = (files: File | File[], excluded: string[] = []) =>
  readBackup({ files: [files].flat(), slug: 'so-tay', excluded })

const refusal = (code: BackupFileErrorCode): BackupReply => ({ ok: false, code })

/** What the hub would store. */
async function sentBy(reply: BackupReply) {
  if (!reply.ok) throw new Error(reply.code)
  const [copy] = reply.copies
  if (!copy) throw new Error('no copy')
  const parts = await Promise.all(copy.chunks.map(({ bytes }) => bytes.text()))
  for (const [index, { checksum }] of copy.chunks.entries()) expect(await sha256Hex(parts[index] ?? '')).toBe(checksum)
  return { ...copy, parts, payload: parts.join('') }
}

describe('readBackup', () => {
  it('finds the page in the zip of the hub and leaves its bytes as they are', async () => {
    const archive = zipOf({
      'access.json': strToU8('{}'),
      ...(await folderOf('cai-dat', payloadOf([['khác', '1']]))),
      ...(await folderOf('so-tay', NOTE)),
    })
    const reply = await read(archive)
    expect(reply).toMatchObject({ ok: true, refused: 0, copies: [{ dropped: [] }] })
    const { manifest, payload, size, checksum } = await sentBy(reply)
    expect(payload).toBe(NOTE)
    expect({ size, checksum }).toEqual({ size: manifest.size, checksum: manifest.checksum })
    expect(manifest).toEqual(await manifestOf('so-tay', NOTE))
  })

  it('cuts a large payload at whole characters, into pieces the hub takes', async () => {
    const around = strToU8(payloadOf([['dài', 'x']])).length
    // Of 4 bytes each, so that no piece can be full; the last case is all that a page may have.
    for (const size of [PIECE_BYTES * 3, SYNC_MAX_PAYLOAD_BYTES - around]) {
      const payload = payloadOf([['dài', `x${'💾'.repeat(size / 4)}`]])
      const { chunks, parts, payload: sent } = await sentBy(await read(zipOf(await folderOf('so-tay', payload))))
      expect(chunks.length).toBeGreaterThan(3)
      expect(chunks.length).toBeLessThanOrEqual(SYNC_MAX_CHUNKS)
      const largest = Math.max(...parts.map((part) => strToU8(part).length))
      expect(largest).toBeLessThanOrEqual(size > 8_000_000 ? SYNC_CHUNK_MAX_BYTES : PIECE_BYTES)
      expect(sent === payload).toBe(true)
    }
  })

  it('reads what GitHub zips of the backup repo, and the same files on their own', async () => {
    // Cut inside the four bytes of the emoji: only the joined files are text.
    const bytes = strToU8(NOTE)
    const cut = NOTE.indexOf('💾') + 12
    const files = {
      'manifest.json': strToU8(
        JSON.stringify(await manifestOf('so-tay', NOTE, { files: ['payload-001.txt', 'payload-002.txt'] })),
      ),
      'payload-001.txt': bytes.slice(0, cut),
      'payload-002.txt': bytes.slice(cut),
    }
    const inRepo = Object.entries(files).map(([name, data]) => [
      `docs-hub-backup-main/snapshots/so-tay/latest/${name}`,
      data,
    ])
    expect((await sentBy(await read(zipOf(Object.fromEntries(inRepo))))).payload).toBe(NOTE)

    const loose = Object.entries(files).map(([name, data]) => new File([data as Uint8Array<ArrayBuffer>], name))
    expect((await sentBy(await read(loose))).payload).toBe(NOTE)
    expect(await read(loose.slice(0, 2))).toEqual(refusal('damaged'))
    // A payload without its manifest says neither whose it is nor whether it is whole.
    expect(await read(loose.slice(1))).toEqual(refusal('not_backup'))
  })

  it('leaves out what the page never uploads, also when the backup is older than that rule', async () => {
    const payload = payloadOf(
      [
        ['ghi-chú', 'giữ'],
        ['mã-pin', '1234'],
        ['theme', 'tối'],
      ],
      'nhat-ky',
      'anh-goc',
    )
    const archive = zipOf(await folderOf('so-tay', payload))
    const reply = await read(archive, ['localStorage:mã-*', 'indexedDB:anh-goc', 'localStorage:theme'])
    const { payload: sent, dropped, size, checksum, manifest } = await sentBy(reply)
    expect(sent).toBe(payloadOf([['ghi-chú', 'giữ']], 'nhat-ky'))
    expect(dropped).toEqual(['localStorage:mã-pin', 'localStorage:theme', 'indexedDB:anh-goc'])
    expect({ size, checksum }).toEqual({ size: strToU8(sent).length, checksum: await sha256Hex(sent) })
    // The manifest goes on telling what the backup has.
    expect(manifest.size).toBe(strToU8(payload).length)
  })

  it('refuses a backup that only has what the page never uploads', async () => {
    const archive = zipOf(await folderOf('so-tay', payloadOf([['mã-pin', '1234']])))
    expect(await read(archive, ['localStorage:mã-pin'])).toEqual(refusal('nothing_left'))
  })

  it('refuses what is no backup, or one of other pages', async () => {
    expect(await read(zipOf({ 'index.html': strToU8('<h1>Trang</h1>') }))).toEqual(refusal('not_backup'))
    // The manifest of a web app, and one that is not JSON.
    const others = { 'manifest.json': strToU8('{"name":"App"}'), 'a/manifest.json': strToU8('không phải JSON') }
    expect(await read(zipOf(others))).toEqual(refusal('not_backup'))
    expect(await read(new File(['chữ'], 'ghi-chu.txt'))).toEqual(refusal('not_backup'))
    expect(await read(zipOf(await folderOf('cai-dat', NOTE)))).toEqual(refusal('other_page'))
    expect(await read(new File(['PK\u0003\u0004 hỏng'], 'sao-luu'))).toEqual(refusal('unreadable'))
    expect(await read(new File(['hỏng'], 'sao-luu.ZIP'))).toEqual(refusal('unreadable'))
  })

  it('refuses data that is not what the device saved', async () => {
    const files = await folderOf('so-tay', NOTE)
    const changed = strToU8(NOTE.replace('Đã', 'Đã đã'))
    const sameSize = strToU8(NOTE.replace('nhat-ky', 'nhat-kY'))
    const path = 'snapshots/so-tay/payload.json'
    expect(await read(zipOf({ ...files, [path]: changed }))).toEqual(refusal('damaged'))
    expect(await read(zipOf({ ...files, [path]: sameSize }))).toEqual(refusal('damaged'))
    const { [path]: _, ...withoutPayload } = files
    expect(await read(zipOf(withoutPayload))).toEqual(refusal('damaged'))
  })

  it('refuses an archive with a byte changed on the way', async () => {
    const files = Object.entries(await folderOf('so-tay', NOTE)).map(([path, data]) => [path, [data, { level: 0 }]])
    const archive = zipSync(Object.fromEntries(files))
    const at = new TextDecoder('latin1').decode(archive).indexOf('nhat-ky')
    archive[at] = 'N'.charCodeAt(0)
    expect(await read(new File([archive as Uint8Array<ArrayBuffer>], 'a.zip'))).toEqual(refusal('corrupt'))
  })

  it('does without a damaged manifest of another page, but says so when nothing else is there', async () => {
    const other = { 'snapshots/cai-dat/manifest.json': strToU8('{"slug":"cai-dat"}') }
    const stored = (files: Record<string, Uint8Array>) => {
      const archive = zipSync(files, { level: 0 })
      const at = new TextDecoder('latin1').decode(archive).indexOf('{"slug":"cai-dat"}')
      archive[at + 1] = 0
      return new File([archive as Uint8Array<ArrayBuffer>], 'a.zip')
    }
    const reply = await read(stored({ ...other, ...(await folderOf('so-tay', NOTE)) }))
    expect((await sentBy(reply)).payload).toBe(NOTE)
    expect(await read(stored(other))).toEqual(refusal('damaged'))
  })

  it('refuses a payload that no device could write back', async () => {
    const later = NOTE.replace('"v":1', '"v":2')
    expect(await read(zipOf(await folderOf('so-tay', later)))).toEqual(refusal('unsupported'))
    expect(await read(zipOf(await folderOf('so-tay', '{"v":1}')))).toEqual(refusal('unsupported'))
  })

  it('refuses more than a page may have without unpacking it', async () => {
    const size = SYNC_MAX_PAYLOAD_BYTES + 1
    const large = await folderOf('so-tay', NOTE, { size })
    expect(await read(zipOf(large))).toEqual(refusal('payload_too_large'))
    // A manifest that says less than there is.
    const lying = {
      ...large,
      ...(await folderOf('so-tay', NOTE)),
      'snapshots/so-tay/payload.json': new Uint8Array(size),
    }
    expect(await read(zipOf(lying))).toEqual(refusal('damaged'))
  })

  it('shows every copy of the page once, the latest first, and counts those it cannot use', async () => {
    const at = async (folder: string, payload: string, change: Partial<SnapshotManifest>) =>
      Object.entries(await folderOf('so-tay', payload, change)).map(([path, data]) => [`${folder}/${path}`, data])
    const older = payloadOf([['ghi-chú', 'cũ']])
    const reply = await read(
      zipOf(
        Object.fromEntries([
          ...(await at('a', older, { id: 3, createdAt: '2026-12-01T01:00:00.000Z' })),
          ...(await at('b', NOTE, {})),
          ...(await at('c', NOTE, {})),
          ...(await at('d', NOTE, { id: 9, checksum: 'sai' })),
          ...(await at('e', payloadOf([]), { id: 1, createdAt: 'chưa ai sửa', deviceId: IMPORT_DEVICE_ID })),
        ]),
      ),
    )
    if (!reply.ok) throw new Error(reply.code)
    expect(reply.copies.map(({ manifest }) => manifest.id)).toEqual([7, 3, 1])
    expect(reply.refused).toBe(1)
  })

  it('reads no more copies of the page than a few, however many of other pages there are', async () => {
    const copiesOf = async (slug: string, count: number) => {
      const folders = Array.from({ length: count }, async (_, i) =>
        Object.entries(await folderOf(slug, NOTE, { id: i + 1 })).map(([path, data]) => [`${slug}-${i}/${path}`, data]),
      )
      return Object.fromEntries((await Promise.all(folders)).flat())
    }
    const others = await copiesOf('cai-dat', MAX_COPIES + 1)
    const most = await read(zipOf({ ...others, ...(await copiesOf('so-tay', MAX_COPIES)) }))
    expect(most.ok && most.copies.length).toBe(MAX_COPIES)
    expect(await read(zipOf(await copiesOf('so-tay', MAX_COPIES + 1)))).toEqual(refusal('too_many_copies'))
    expect(backupFileErrorText('too_many_copies')).toContain('hơn 20 bản')
  })
})

it('has Vietnamese words for every refusal', () => {
  const codes: BackupFileErrorCode[] = [
    ...(['not_backup', 'other_page', 'damaged', 'payload_too_large', 'unsupported', 'nothing_left'] as const),
    ...(['archive_too_large', 'unpacked_too_large', 'too_many_files', 'file_too_large'] as const),
    ...(['duplicate_path', 'empty', 'corrupt', 'unreadable', 'too_many_copies'] as const),
  ]
  for (const code of codes) expect(backupFileErrorText(code)).toMatch(/không|chưa/i)
})
