import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { openArchive, UNZIP_LIMITS, UnzipError, unzipBlob, unzipSite } from './unzip'

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

function codeOf(action: () => unknown): string {
  try {
    action()
  } catch (error) {
    return error instanceof UnzipError ? `${error.code}${error.path ? ` ${error.path}` : ''}` : String(error)
  }
  return 'ok'
}

/** Overwrites a little-endian number at `offset` of the first directory record (signature PK\1\2). */
function patchDirectory(archive: Uint8Array, offset: number, value: number, bytes: 2 | 4): Uint8Array {
  const copy = archive.slice()
  const at = copy.findIndex(
    (_, i) => copy[i] === 0x50 && copy[i + 1] === 0x4b && copy[i + 2] === 1 && copy[i + 3] === 2,
  )
  const view = new DataView(copy.buffer)
  if (bytes === 2) view.setUint16(at + offset, value, true)
  else view.setUint32(at + offset, value, true)
  return copy
}
/** Gives a file another name of the same length, in its local header and in the directory. */
function rename(archive: Uint8Array, from: string, to: string): Uint8Array {
  const text = Array.from(archive, (byte) => String.fromCharCode(byte)).join('')
  return Uint8Array.from(text.replaceAll(from, to), (character) => character.charCodeAt(0))
}
const COMPRESSION = 10
const CRC = 16
const UNPACKED_SIZE = 24

describe('unzipSite', () => {
  it('unpacks files without the shared folder, the folders themselves and the leftovers', () => {
    const archive = zipSync({
      'trang/': new Uint8Array(),
      'trang/index.html': strToU8('<h1>Xin chào</h1>'),
      'trang/anh/rong.png': new Uint8Array(),
      'trang/.DS_Store': strToU8('x'),
      '__MACOSX/trang/._index.html': strToU8('x'),
    })
    const { files, skipped } = unzipSite(archive)
    expect(files.map((file) => [file.path, text(file.bytes)])).toEqual([
      ['index.html', '<h1>Xin chào</h1>'],
      ['anh/rong.png', ''],
    ])
    expect(skipped).toEqual(['trang/.DS_Store', '__MACOSX/trang/._index.html'])
  })

  it('reads stored files and names in Vietnamese, also from macOS zips that do not mark them as UTF-8', () => {
    const archive = zipSync({ 'cài đặt.html': [strToU8('a'), { level: 0 }], 'index.html': strToU8('b') })
    expect(unzipSite(archive).files.map((file) => file.path)).toEqual(['cài đặt.html', 'index.html'])
    const unmarked = archive.slice()
    for (let i = 0; i < unmarked.length - 10; i++) {
      const signature = unmarked[i] === 0x50 && unmarked[i + 1] === 0x4b ? `${unmarked[i + 2]}${unmarked[i + 3]}` : ''
      // The UTF-8 flag (bit 11) of local headers and directory records.
      if (signature === '34') unmarked[i + 7] = 0
      if (signature === '12') unmarked[i + 9] = 0
    }
    expect(unmarked).not.toEqual(archive)
    expect(unzipSite(unmarked).files.map((file) => file.path)).toEqual(['cài đặt.html', 'index.html'])
  })

  it('stops before unpacking when the declared sizes pass a limit', () => {
    const zeros = new Uint8Array(1024 * 1024)
    const archive = zipSync({ 'index.html': strToU8('x'), 'a.bin': zeros, 'b.bin': zeros })
    expect(archive.byteLength).toBeLessThan(10_000)
    const limit = (patch: Partial<typeof UNZIP_LIMITS>) =>
      codeOf(() => unzipSite(archive, { ...UNZIP_LIMITS, ...patch }))
    expect(limit({})).toBe('ok')
    expect(limit({ unpackedBytes: 2 * 1024 * 1024 })).toBe('unpacked_too_large')
    expect(limit({ archiveBytes: 100 })).toBe('archive_too_large')
    expect(limit({ files: 2 })).toBe('too_many_files')
    expect(limit({ entries: 2 })).toBe('too_many_files')
  })

  it('refuses a file over 25 MiB by name', () => {
    const archive = zipSync({ 'x/index.html': strToU8('x'), 'x/phim.mp4': new Uint8Array(25 * 1024 * 1024 + 1) })
    expect(codeOf(() => unzipSite(archive))).toBe('file_too_large phim.mp4')
  })

  it('refuses a file that is longer or shorter than the directory declares', () => {
    const archive = zipSync({ 'index.html': new Uint8Array(500_000) })
    expect(codeOf(() => unzipSite(patchDirectory(archive, UNPACKED_SIZE, 10, 4)))).toBe('corrupt index.html')
    expect(codeOf(() => unzipSite(patchDirectory(archive, UNPACKED_SIZE, 600_000, 4)))).toBe('unreadable index.html')
  })

  it('refuses a file whose content is not what was packed', () => {
    const content = strToU8('<h1>Xin chào</h1>')
    const stored = zipSync({ 'a/anh.png': strToU8('x'), 'a/index.html': [content, { level: 0 }] })
    const damaged = stored.slice()
    // Not just the last X: the directory after the content holds the time of packing, which has that byte at times.
    const at = stored.findIndex((_, i) => text(stored.subarray(i, i + 3)) === 'Xin')
    damaged[at] = 'Y'.charCodeAt(0)
    expect(codeOf(() => unzipSite(stored))).toBe('ok')
    expect(codeOf(() => unzipSite(damaged))).toBe('corrupt index.html')
    const wrongSum = patchDirectory(zipSync({ 'index.html': content }), CRC, 1, 4)
    expect(codeOf(() => unzipSite(wrongSum))).toBe('corrupt index.html')
    // Leftovers are not unpacked, so they cannot spoil the page.
    const leftover = patchDirectory(zipSync({ '.DS_Store': content, 'index.html': content }), CRC, 1, 4)
    expect(codeOf(() => unzipSite(leftover))).toBe('ok')
  })

  it('reads the sums of a zip64 archive and behind a comment', () => {
    const plain = zipSync({ 'a.html': strToU8('1'), 'index.html': strToU8('2') })
    const end = plain.byteLength - 22
    const view = new DataView(plain.buffer, plain.byteOffset)
    const zip64 = new DataView(new ArrayBuffer(56 + 20))
    zip64.setUint32(0, 0x06064b50, true)
    zip64.setUint32(32, 2, true)
    zip64.setUint32(48, view.getUint32(end + 16, true), true)
    zip64.setUint32(56, 0x07064b50, true)
    zip64.setUint32(64, end, true)
    const tail = plain.slice(end)
    // The 32-bit offset says "see the zip64 record".
    new DataView(tail.buffer).setUint32(16, 0xffffffff, true)
    new DataView(tail.buffer).setUint16(20, 3, true)
    const archive = Uint8Array.from([...plain.slice(0, end), ...new Uint8Array(zip64.buffer), ...tail, 1, 2, 3])
    expect(unzipSite(archive).files.map((file) => text(file.bytes))).toEqual(['1', '2'])
  })

  it('refuses unknown compression, encrypted and broken archives', () => {
    const deflated = zipSync({ 'index.html': strToU8('x'.repeat(100)) })
    expect(codeOf(() => unzipSite(patchDirectory(deflated, COMPRESSION, 99, 2)))).toBe('unreadable index.html')
    const stored = zipSync({ 'index.html': [strToU8('x'.repeat(100)), { level: 0 }] })
    expect(codeOf(() => unzipSite(patchDirectory(stored, UNPACKED_SIZE, 88, 4)))).toBe('unreadable index.html')
    expect(codeOf(() => unzipSite(strToU8('<!doctype html>')))).toBe('unreadable')
    expect(codeOf(() => unzipSite(new Uint8Array()))).toBe('unreadable')
    expect(codeOf(() => unzipSite(deflated.slice(0, -30)))).toBe('unreadable')
  })

  it('refuses two files under one name instead of keeping the last', () => {
    const archive = zipSync({ 'a.html': strToU8('1'), 'b.html': strToU8('2') })
    expect(codeOf(() => unzipSite(rename(archive, 'b.html', 'a.html')))).toBe('duplicate_path a.html')
  })

  it('refuses a name that would change the result object itself', () => {
    const archive = zipSync({ 'some-name': strToU8('x') })
    expect(codeOf(() => unzipSite(rename(archive, 'some-name', '__proto__')))).toBe('unreadable __proto__')
  })

  it('says when nothing is left after the leftovers', () => {
    expect(codeOf(() => unzipSite(zipSync({ 'a/.DS_Store': strToU8('x') })))).toBe('empty')
  })
})

it('answers the worker with blobs, or with the error as plain data', async () => {
  const reply = await unzipBlob(new Blob([zipSync({ 'a/index.html': strToU8('<p>1</p>') })]))
  expect(reply).toMatchObject({ ok: true, files: [{ path: 'index.html' }], skipped: [] })
  if (reply.ok) expect(await reply.files[0]?.blob.text()).toBe('<p>1</p>')
  expect(await unzipBlob(new Blob(['không phải zip']))).toEqual({ ok: false, code: 'unreadable', path: undefined })
})

describe('openArchive', () => {
  const archive = zipSync({ 'a/b.txt': strToU8('một'), 'c.txt': [strToU8('hai'), { level: 0 }] })
  const failure = (read: Promise<unknown>) =>
    read.then(
      () => 'ok',
      (error) =>
        codeOf(() => {
          throw error
        }),
    )

  it('lists the files with their folders and unpacks the one that is asked for', async () => {
    const files = openArchive(archive)
    expect(files.map(({ path, size }) => [path, size])).toEqual([
      ['a/b.txt', 5],
      ['c.txt', 3],
    ])
    expect(await Promise.all(files.map(async (file) => text(await file.read())))).toEqual(['một', 'hai'])
  })

  it('tells a damaged file from the others', async () => {
    const [damaged, whole] = openArchive(patchDirectory(archive, CRC, 1, 4))
    expect(await failure(damaged?.read() ?? Promise.resolve())).toBe('corrupt a/b.txt')
    expect(text((await whole?.read()) ?? new Uint8Array())).toBe('hai')
  })

  it('refuses what is too large or no archive', () => {
    expect(codeOf(() => openArchive(archive, { ...UNZIP_LIMITS, archiveBytes: 10 }))).toBe('archive_too_large')
    expect(codeOf(() => openArchive(strToU8('không phải zip')))).toBe('unreadable')
  })
})
