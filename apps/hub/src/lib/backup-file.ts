import {
  digestHex,
  type SnapshotImportRules,
  type SnapshotManifest,
  SnapshotManifestSchema,
  withExclusions,
} from '@docs-hub/shared'
import { createExcludeMatcher } from '../../../gate/src/client/exclude'
import { parsePayload, serializePayload, splitUtf8 } from '../../../gate/src/client/payload'
import { type SnapshotPayload, SYNC_MAX_CHUNKS, SYNC_MAX_PAYLOAD_BYTES } from '../../../gate/src/sync-protocol'
import { type ArchiveFile, openArchive, UNZIP_LIMITS, UnzipError, type UnzipErrorCode } from './unzip'

// Finds the saved data of one page in a backup (issue #64): the zip of "Tải bản sao lưu" (api-backup.ts), a zip that
// GitHub makes of the backup repo, or the files of one snapshot as they lie there (apps/hub/worker/backup/run.ts). All of
// them have a manifest.json next to the files it names. The file is untrusted, and the hub cannot read a payload in the
// CPU time of a request (D-14), so everything about its content is checked here, with the code of sync.js.

export type BackupFileErrorCode =
  | UnzipErrorCode
  /** No manifest of a backup in it. */
  | 'not_backup'
  /** Only data of other pages. */
  | 'other_page'
  /** A file is missing, or the data is not what the device saved. */
  | 'damaged'
  | 'payload_too_large'
  /** Whole, but not a payload that sync.js of today can write back. */
  | 'unsupported'
  /** It only held what the page never uploads. */
  | 'nothing_left'
  /** More than MAX_COPIES of the page. */
  | 'too_many_copies'

export class BackupFileError extends Error {
  readonly code: BackupFileErrorCode

  constructor(code: BackupFileErrorCode) {
    super(`Backup file refused: ${code}`)
    this.name = 'BackupFileError'
    this.code = code
  }
}

/** One snapshot of a backup, ready to send. */
export interface BackupCopy {
  manifest: SnapshotManifest
  /** Of what is sent: the data of the backup without `dropped`. */
  size: number
  checksum: string
  /** At most SYNC_MAX_CHUNKS of them, characters whole. */
  chunks: { bytes: Blob; checksum: string }[]
  /** Keys and databases that were left out because the page never uploads them: `localStorage:pin`. */
  dropped: string[]
}

export interface BackupCopies {
  /** The latest change first. */
  copies: BackupCopy[]
  /** Snapshots of the page that cannot be used. */
  refused: number
}

/** Answer of the worker: a class does not survive `postMessage`. */
export type BackupReply = ({ ok: true } & BackupCopies) | { ok: false; code: BackupFileErrorCode }

/** What the worker is asked for. */
export interface BackupQuestion {
  files: readonly File[]
  slug: string
  excluded: SnapshotImportRules['excluded']
}

/** The data of all pages, hardly compressed when it is pictures: as much as the hub keeps in all (D-65). */
const ARCHIVE_LIMITS = { ...UNZIP_LIMITS, archiveBytes: 300 * 1024 * 1024 }
const MANIFEST_MAX_BYTES = 100_000
/** A backup has one snapshot of a page; every one of them can be 20 MB to unpack, read and keep in memory. */
export const MAX_COPIES = 20
/**
 * Smaller than SYNC_CHUNK_MAX_BYTES, which takes most of the CPU time of a request in the gate alone (D-65): the hub also
 * reads the session and the page. Only data that would need more than SYNC_MAX_CHUNKS of them goes in larger ones.
 */
export const PIECE_BYTES = 100_000

const isZip = async (file: File) => /\.zip$/i.test(file.name) || (await file.slice(0, 4).text()) === 'PK\u0003\u0004'

async function openFiles(files: readonly File[]): Promise<ArchiveFile[]> {
  const [first] = files
  if (first && files.length === 1 && (await isZip(first))) {
    if (first.size > ARCHIVE_LIMITS.archiveBytes) throw new UnzipError('archive_too_large')
    return openArchive(new Uint8Array(await first.arrayBuffer()), ARCHIVE_LIMITS)
  }
  return files.map((file) => ({
    path: file.name,
    size: file.size,
    read: async () => new Uint8Array(await file.arrayBuffer()),
  }))
}

interface Found {
  manifest: SnapshotManifest
  /** Folder of manifest.json, with a slash at its end. */
  folder: string
}

/** The manifests in the files; `damaged` when one could not be read, so what it names is missing here. */
async function findManifests(
  files: readonly ArchiveFile[],
  slug: string,
): Promise<{ found: Found[]; own: Found[]; damaged: boolean }> {
  const found: Found[] = []
  const own: Found[] = []
  let damaged = false
  for (const file of files) {
    const [, folder] = /^(.*\/|)manifest\.json$/.exec(file.path) ?? []
    if (folder === undefined || file.size > MANIFEST_MAX_BYTES) continue
    try {
      const text = new TextDecoder().decode(await file.read())
      const manifest = SnapshotManifestSchema.safeParse(JSON.parse(text)).data
      // A web app has a manifest.json too.
      if (manifest) found.push({ manifest, folder })
      if (manifest?.slug === slug) own.push({ manifest, folder })
    } catch (error) {
      // Perhaps of another page: this one's may still be whole. What is not JSON is not one of ours.
      damaged ||= error instanceof UnzipError
    }
    if (own.length > MAX_COPIES) throw new BackupFileError('too_many_copies')
  }
  return { found, own, damaged }
}

/** The bytes the device saved; throws unless they are all there. */
async function readPayload(files: readonly ArchiveFile[], { manifest, folder }: Found) {
  if (manifest.size > SYNC_MAX_PAYLOAD_BYTES) throw new BackupFileError('payload_too_large')
  const parts = manifest.files.map((name) => files.find((file) => file.path === folder + name))
  // The sizes first: a manifest that lies must not make this read more than one payload.
  if (parts.reduce((sum, part) => sum + (part?.size ?? Number.NaN), 0) !== manifest.size) {
    throw new BackupFileError('damaged')
  }
  const payload = new Uint8Array(manifest.size)
  let offset = 0
  for (const part of parts) {
    const bytes = (await part?.read()) ?? new Uint8Array()
    payload.set(bytes, offset)
    offset += bytes.byteLength
  }
  if ((await digestHex(payload)) !== manifest.checksum) throw new BackupFileError('damaged')
  return payload
}

function parse(bytes: Uint8Array): SnapshotPayload {
  try {
    return parsePayload(bytes)
  } catch {
    throw new BackupFileError('unsupported')
  }
}

/** Takes out what sync.js would leave out today: the backup can be from before a name was added to the list. */
function leaveOut(payload: SnapshotPayload, excluded: readonly string[]) {
  const never = createExcludeMatcher({ localStorage: [], indexedDB: [], ...withExclusions({}, excluded) })
  const dropped = [
    ...payload.localStorage.filter(([key]) => never.localStorageKey(key)).map(([key]) => `localStorage:${key}`),
    ...payload.indexedDB.filter(({ name }) => never.database(name)).map(({ name }) => `indexedDB:${name}`),
  ]
  const localStorage = payload.localStorage.filter(([key]) => !never.localStorageKey(key))
  const indexedDB = payload.indexedDB.filter(({ name }) => !never.database(name))
  return { rest: { ...payload, localStorage, indexedDB }, dropped }
}

async function readCopy(files: readonly ArchiveFile[], found: Found, excluded: readonly string[]): Promise<BackupCopy> {
  const saved = await readPayload(files, found)
  const { rest, dropped } = leaveOut(parse(saved), excluded)
  if (dropped.length > 0 && rest.localStorage.length + rest.indexedDB.length === 0) {
    throw new BackupFileError('nothing_left')
  }
  // Untouched data stays what it is, byte for byte: a device that still has it finds that nothing differs.
  const bytes = dropped.length > 0 ? serializePayload(rest) : saved
  // A piece can end up to 3 bytes earlier, where a character begins.
  const pieceBytes = Math.max(PIECE_BYTES, Math.ceil(bytes.byteLength / SYNC_MAX_CHUNKS) + 3)
  const parts = splitUtf8(bytes, pieceBytes) as Uint8Array<ArrayBuffer>[]
  return {
    manifest: found.manifest,
    size: bytes.byteLength,
    checksum: await digestHex(bytes),
    chunks: await Promise.all(
      parts.map(async (part) => ({ bytes: new Blob([part]), checksum: await digestHex(part) })),
    ),
    dropped,
  }
}

const codeOf = (error: unknown) =>
  error instanceof BackupFileError || error instanceof UnzipError ? error.code : 'unreadable'

/** The snapshots of the page `slug` in the picked files; the code of the first problem when none can be used. */
export async function readBackup({ files: picked, slug, excluded }: BackupQuestion): Promise<BackupReply> {
  try {
    const files = await openFiles(picked)
    const { found: all, own, damaged } = await findManifests(files, slug)
    if (own.length === 0 && damaged) throw new BackupFileError('damaged')
    if (all.length === 0) throw new BackupFileError('not_backup')
    if (own.length === 0) throw new BackupFileError('other_page')
    const copies: BackupCopy[] = []
    const problems: BackupFileErrorCode[] = []
    for (const found of own) {
      try {
        const copy = await readCopy(files, found, excluded)
        const isTwice = copies.some(
          ({ manifest, checksum }) => manifest.id === copy.manifest.id && checksum === copy.checksum,
        )
        if (!isTwice) copies.push(copy)
      } catch (error) {
        problems.push(codeOf(error))
      }
    }
    const [problem] = problems
    if (copies.length === 0 && problem) return { ok: false, code: problem }
    const timeOf = ({ manifest }: BackupCopy) => Date.parse(manifest.createdAt) || 0
    return { ok: true, copies: copies.sort((a, b) => timeOf(b) - timeOf(a)), refused: problems.length }
  } catch (error) {
    return { ok: false, code: codeOf(error) }
  }
}

/** Why there is nothing to bring back, in Vietnamese. */
export function backupFileErrorText(code: BackupFileErrorCode): string {
  switch (code) {
    case 'not_backup':
    case 'empty':
      return 'Không thấy bản sao lưu nào của docs-hub trong file đã chọn. Chưa có gì thay đổi.'
    case 'other_page':
      return 'Bản sao lưu này không có dữ liệu của trang đang mở, chỉ có của trang khác. Chưa có gì thay đổi.'
    case 'damaged':
    case 'corrupt':
      return 'Dữ liệu trong bản sao lưu bị thiếu hoặc không khớp mã kiểm tra nên hub không nhận. Hãy tải lại file sao lưu, hoặc chọn file khác.'
    case 'payload_too_large':
      return 'Dữ liệu trong bản sao lưu lớn hơn 20 MB, mức tối đa của một trang, nên hub không nhận.'
    case 'archive_too_large':
    case 'unpacked_too_large':
    case 'too_many_files':
    case 'file_too_large':
      return 'File này quá lớn hoặc có quá nhiều file nên hub không mở. Chưa có gì thay đổi.'
    case 'unsupported':
      return 'Dữ liệu trong bản sao lưu có định dạng mà docs-hub không đọc được, nên không nạp.'
    case 'nothing_left':
      return 'Bản sao lưu này chỉ có phần dữ liệu mà trang đã khai là chỉ nằm trên thiết bị, nên không có gì để nạp.'
    case 'too_many_copies':
      return `File này có hơn ${MAX_COPIES} bản dữ liệu của trang, trong khi một bản sao lưu chỉ có một bản, nên hub không đọc. Hãy chọn đúng một file sao lưu. Chưa có gì thay đổi.`
    case 'duplicate_path':
    case 'unreadable':
      return 'Không mở được file: file bị hỏng, có mật khẩu hoặc dùng kiểu nén lạ. Chưa có gì thay đổi.'
  }
}
