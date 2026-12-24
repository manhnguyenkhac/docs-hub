import { PUBLISH_MAX_FILES, SITE_MAX_FILE_BYTES } from '@docs-hub/shared'
import { type UnzipFileInfo, unzipSync } from 'fflate'
import { type ChosenFile, cleanSiteFiles } from './site-files'

// Unzips a page in the browser (D-14, D-23). The archive is untrusted: its own directory is read first and checked
// against the limits, then each file is inflated into a buffer of exactly the size the directory declares, so an
// archive that lies about its sizes never gets more of the phone's memory. fflate cuts such a file short without a
// word and does not check the CRC-32, so both are compared here: a damaged file must not be published.

const MIB = 1024 * 1024

export const UNZIP_LIMITS = {
  archiveBytes: 100 * MIB,
  /** Everything unpacked is in memory at once. */
  unpackedBytes: 200 * MIB,
  files: PUBLISH_MAX_FILES,
  /** Folders and skipped files included: bounds the walk through the directory. */
  entries: 20_000,
}

export type UnzipErrorCode =
  | 'archive_too_large'
  | 'unpacked_too_large'
  | 'too_many_files'
  | 'file_too_large'
  | 'duplicate_path'
  | 'empty'
  | 'corrupt'
  | 'unreadable'

export class UnzipError extends Error {
  readonly code: UnzipErrorCode
  readonly path: string | undefined

  constructor(code: UnzipErrorCode, path?: string) {
    super(`Unzip failed: ${code}`)
    this.name = 'UnzipError'
    this.code = code
    this.path = path
  }
}

/**
 * Zips made by macOS hold UTF-8 names without saying so, and fflate then reads each byte as one character
 * ("Cài" → "CÃ i"). Bytes that are valid UTF-8 are read as such; anything else keeps fflate's reading.
 */
function readableName(name: string): string {
  const codes = Array.from(name, (character) => character.codePointAt(0) ?? 0)
  if (codes.every((code) => code < 0x80) || codes.some((code) => code > 0xff)) return name
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(codes))
  } catch {
    return name
  }
}

const CRC_TABLE = Int32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  return crc
})

/** Signed numbers and an index: about five times faster than `for…of`, and a page can have 200 MiB. */
function crc32(bytes: Uint8Array): number {
  let crc = -1
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8)
  }
  return ~crc >>> 0
}

/**
 * CRC-32 of the first `count` entries, in the order of the directory. fflate reads the same records but does not hand
 * this field over. If the two ever found different records, the sums would not match and the zip would be refused.
 */
function directoryCrcs(archive: Uint8Array, count: number): number[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let end = archive.byteLength - 22
  while (view.getUint32(end, true) !== 0x06054b50) end -= 1
  let at = view.getUint32(end + 16, true)
  // A zip64 archive has its real offset in a second record.
  if (end >= 20 && view.getUint32(end - 20, true) === 0x07064b50) {
    const zip64 = view.getUint32(end - 12, true)
    if (view.getUint32(zip64, true) === 0x06064b50) at = view.getUint32(zip64 + 48, true)
  }
  const crcs: number[] = []
  while (crcs.length < count) {
    crcs.push(view.getUint32(at + 16, true))
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return crcs
}

interface Entry {
  path: string
  /** Name in the archive, the key of fflate's result. */
  name: string
  size: number
  crc: number
}

function listEntries(archive: Uint8Array, limits: typeof UNZIP_LIMITS): Entry[] {
  /** With the place of each one in the directory. */
  const entries: (Omit<Entry, 'crc'> & { index: number })[] = []
  const names = new Set<string>()
  let seen = 0
  const visit = (file: UnzipFileInfo): boolean => {
    seen += 1
    if (seen > limits.entries) throw new UnzipError('too_many_files')
    if (file.name.endsWith('/')) return false
    const path = readableName(file.name)
    // Two files under one name would silently become one.
    if (names.has(file.name)) throw new UnzipError('duplicate_path', path)
    names.add(file.name)
    const stored = file.compression === 0
    // Other methods cannot be read; a stored file that grew is encrypted.
    if ((!stored && file.compression !== 8) || (stored && file.size !== file.originalSize)) {
      throw new UnzipError('unreadable', path)
    }
    entries.push({ path, name: file.name, size: file.originalSize, index: seen - 1 })
    return false
  }
  unzipSync(archive, { filter: visit })
  const crcs = directoryCrcs(archive, seen)
  return entries.map(({ index, ...entry }) => ({ ...entry, crc: crcs[index] as number }))
}

/** What fflate made of an entry, when that is what the directory says. */
function checkedBytes(unpacked: Record<string, Uint8Array>, { path, name, size, crc }: Entry): Uint8Array<ArrayBuffer> {
  const bytes = Object.hasOwn(unpacked, name) ? unpacked[name] : undefined
  if (bytes?.byteLength !== size) throw new UnzipError('unreadable', path)
  if (crc32(bytes) !== crc) throw new UnzipError('corrupt', path)
  return bytes as Uint8Array<ArrayBuffer>
}

const asUnzipError = (error: unknown) => (error instanceof UnzipError ? error : new UnzipError('unreadable'))

export interface ArchiveFile {
  path: string
  /** Bytes once unpacked. */
  size: number
  /** Unpacks this file alone; rejects with UnzipError when it is damaged. */
  read(): Promise<Uint8Array<ArrayBuffer>>
}

/** The files of any archive, without unpacking them; throws UnzipError. */
export function openArchive(archive: Uint8Array, limits = UNZIP_LIMITS): ArchiveFile[] {
  if (archive.byteLength > limits.archiveBytes) throw new UnzipError('archive_too_large')
  try {
    return listEntries(archive, limits).map((entry) => ({
      path: entry.path,
      size: entry.size,
      async read() {
        try {
          return checkedBytes(unzipSync(archive, { filter: ({ name }) => name === entry.name }), entry)
        } catch (error) {
          throw asUnzipError(error)
        }
      },
    }))
  } catch (error) {
    throw asUnzipError(error)
  }
}

/** The files of a page zip, cleaned; throws UnzipError before anything is unpacked when a limit is exceeded. */
export function unzipSite(
  archive: Uint8Array,
  limits = UNZIP_LIMITS,
): { files: { path: string; bytes: Uint8Array<ArrayBuffer> }[]; skipped: string[] } {
  if (archive.byteLength > limits.archiveBytes) throw new UnzipError('archive_too_large')
  try {
    const { files, skipped } = cleanSiteFiles(listEntries(archive, limits))
    if (files.length === 0) throw new UnzipError('empty')
    if (files.length > limits.files) throw new UnzipError('too_many_files')
    let total = 0
    for (const file of files) {
      if (file.size > SITE_MAX_FILE_BYTES) throw new UnzipError('file_too_large', file.path)
      total += file.size
    }
    if (total > limits.unpackedBytes) throw new UnzipError('unpacked_too_large')

    const wanted = new Set(files.map((file) => file.name))
    const unpacked = unzipSync(archive, { filter: (file) => wanted.has(file.name) })
    return {
      files: files.map((file) => ({ path: file.path, bytes: checkedBytes(unpacked, file) })),
      skipped,
    }
  } catch (error) {
    throw asUnzipError(error)
  }
}

/** Answer of the unzip worker: errors travel as plain data, a class does not survive `postMessage`. */
export type UnzipReply =
  | { ok: true; files: ChosenFile[]; skipped: string[] }
  | { ok: false; code: UnzipErrorCode; path?: string | undefined }

export async function unzipBlob(archive: Blob): Promise<UnzipReply> {
  try {
    if (archive.size > UNZIP_LIMITS.archiveBytes) throw new UnzipError('archive_too_large')
    const { files, skipped } = unzipSite(new Uint8Array(await archive.arrayBuffer()))
    return { ok: true, files: files.map(({ path, bytes }) => ({ path, blob: new Blob([bytes]) })), skipped }
  } catch (error) {
    if (error instanceof UnzipError) return { ok: false, code: error.code, path: error.path }
    return { ok: false, code: 'unreadable' }
  }
}
