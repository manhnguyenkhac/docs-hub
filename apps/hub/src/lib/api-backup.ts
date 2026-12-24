import {
  type BackupPage,
  type BackupResponse,
  type BackupSnapshot,
  backupJson,
  type CatalogResponse,
  payloadVersionOf,
  snapshotManifest,
} from '@docs-hub/shared'
import { queryOptions } from '@tanstack/react-query'
import { strToU8, Zip, ZipDeflate } from 'fflate'
import { ApiError, request } from './api'
import { errorText } from './api-access'

// The backup the owner saves to a file (T5.4; contract in @docs-hub/shared backup.ts). The Worker only hands out pieces
// (10 ms CPU, D-14): joining, checking and zipping them happens here.

export const backupQuery = queryOptions({
  queryKey: ['backup'],
  queryFn: () => request<BackupResponse>('/api/backup'),
  retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
})

/** A page whose app data did not arrive, or not as its device saved it. */
export interface MissingPage {
  slug: string
  title: string
  /** Vietnamese, for the screen and for INCOMPLETE_FILE. */
  reason: string
}

export interface Backup {
  /** Null when there are pages with app data and none of it arrived. */
  file: Blob | null
  missing: MissingPage[]
  pagesTotal: number
}

/** In the zip only when data is missing: the file is opened long after the screen that said so. */
export const INCOMPLETE_FILE = 'CHUA-DAY-DU.txt'

/** What arrived is not what the device saved. */
export class ChecksumError extends Error {}

function missingReason(error: unknown): string {
  if (error instanceof ChecksumError) return 'Dữ liệu tải về không khớp mã kiểm tra.'
  // The gate pruned the snapshot between the list and its download.
  if (error instanceof ApiError && error.code === 'snapshot_not_found') return 'Vừa được thay bằng bản mới hơn.'
  return errorText(error, 'Không tải được.')
}

const incompleteText = (missing: MissingPage[], pagesTotal: number) =>
  [
    `Bản sao lưu này chưa đầy đủ: thiếu dữ liệu ứng dụng của ${missing.length}/${pagesTotal} trang.`,
    '',
    ...missing.map(({ slug, title, reason }) => `- ${title} (${slug}): ${reason}`),
    '',
    'Hãy tải lại bản sao lưu trên hub để có dữ liệu của các trang này.',
    '',
  ].join('\n')

export interface BackupProgress {
  pagesDone: number
  pagesTotal: number
  bytesDone: number
  bytesTotal: number
}

async function readChunk(id: number, idx: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(`/api/backup/snapshots/${id}/chunks/${idx}`, { credentials: 'same-origin', signal })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null
    throw new ApiError(response.status, body?.error?.code ?? `http_${response.status}`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A zip written file by file: only its compressed output stays in memory. */
function createZip() {
  const parts: Uint8Array<ArrayBuffer>[] = []
  let failure: Error | null = null
  const zip = new Zip((error, data) => {
    if (error) failure ??= error
    else parts.push(data)
  })
  return {
    open(path: string): ZipDeflate {
      const file = new ZipDeflate(path)
      zip.add(file)
      return file
    },
    add(path: string, text: string) {
      this.open(path).push(strToU8(text), true)
    },
    finish(): Blob {
      zip.end()
      if (failure) throw failure
      return new Blob(parts, { type: 'application/zip' })
    },
  }
}

/** The data of a snapshot; throws ChecksumError when it is not exactly what the device saved. */
export async function readPayload(
  snapshot: Pick<BackupSnapshot, 'id' | 'size' | 'checksum' | 'chunks'>,
  onBytes: (count: number) => void,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const payload = new Uint8Array(snapshot.size)
  let received = 0
  for (let idx = 0; idx < snapshot.chunks; idx++) {
    const chunk = await readChunk(snapshot.id, idx, signal)
    if (received + chunk.length > snapshot.size) throw new ChecksumError()
    payload.set(chunk, received)
    received += chunk.length
    onBytes(chunk.length)
  }
  if (received !== snapshot.size || (await sha256Hex(payload)) !== snapshot.checksum) throw new ChecksumError()
  return payload
}

/** Bytes compressed at a time; the browser can draw in between. */
const COMPRESS_STEP = 1_000_000

/** A file cannot be taken out of the zip again, so `payload` must be checked first. */
async function addSnapshot(
  zip: ReturnType<typeof createZip>,
  { slug, snapshot }: BackupPage,
  payload: Uint8Array<ArrayBuffer>,
  customer: string | null | undefined,
): Promise<void> {
  const folder = `snapshots/${slug}`
  const file = zip.open(`${folder}/payload.json`)
  for (let start = 0; start < payload.length; start += COMPRESS_STEP) {
    file.push(payload.subarray(start, start + COMPRESS_STEP))
    await new Promise((resolve) => setTimeout(resolve))
  }
  file.push(new Uint8Array(), true)
  const version = payloadVersionOf(new TextDecoder().decode(payload.subarray(0, 20)))
  zip.add(`${folder}/manifest.json`, backupJson(snapshotManifest(slug, snapshot, version, ['payload.json'], customer)))
}

/**
 * Builds the zip: the latest app data of every page, how the pages are shared and the catalog. Data that does not arrive
 * or fails its check is left out and named, on the screen and in the zip, so one page never costs the backup of the
 * others. Fails when the lists do not arrive.
 */
export async function buildBackup(
  onProgress: (progress: BackupProgress) => void,
  signal: AbortSignal,
): Promise<Backup> {
  const [{ pages, access }, catalog] = await Promise.all([
    request<BackupResponse>('/api/backup', { signal }),
    // Not the copy saved on this device: a backup is made of what the server has now.
    request<CatalogResponse>('/api/pages', { signal }),
  ])
  const progress: BackupProgress = {
    pagesDone: 0,
    pagesTotal: pages.length,
    bytesDone: 0,
    bytesTotal: pages.reduce((sum, page) => sum + page.snapshot.size, 0),
  }
  onProgress({ ...progress })
  const zip = createZip()
  const missing: MissingPage[] = []
  let bytesBefore = 0
  for (const page of pages) {
    const onBytes = (count: number) => {
      progress.bytesDone += count
      onProgress({ ...progress })
    }
    let payload: Uint8Array<ArrayBuffer> | null = null
    try {
      payload = await readPayload(page.snapshot, onBytes, signal)
    } catch (error) {
      missing.push({ slug: page.slug, title: page.title, reason: missingReason(error) })
    }
    // Leaving the screen is no missing page.
    signal.throwIfAborted()
    const customer = catalog.pages.find(({ slug }) => slug === page.slug)?.customer
    if (payload) await addSnapshot(zip, page, payload, customer)
    bytesBefore += page.snapshot.size
    progress.bytesDone = bytesBefore
    progress.pagesDone += 1
    onProgress({ ...progress })
  }
  signal.throwIfAborted()
  const pagesTotal = pages.length
  if (pagesTotal > 0 && missing.length === pagesTotal) return { file: null, missing, pagesTotal }
  if (missing.length > 0) zip.add(INCOMPLETE_FILE, incompleteText(missing, pagesTotal))
  zip.add('access.json', backupJson(access))
  zip.add('catalog.json', backupJson(catalog.pages))
  return { file: zip.finish(), missing, pagesTotal }
}

/**
 * `docs-hub-backup-2026-12-13.zip`, with the date of the device. An incomplete one says so, or it could take the place
 * of an older file that has everything.
 */
export function backupFileName(now: Date, complete: boolean): string {
  const twoDigits = (value: number) => String(value).padStart(2, '0')
  return `docs-hub-backup-${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}${complete ? '' : '-chua-day-du'}.zip`
}
