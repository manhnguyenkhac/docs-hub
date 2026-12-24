import {
  excludeFingerprint,
  type PageSnapshot,
  type PageSnapshots,
  type SnapshotImportRules,
  SnapshotImportRulesSchema,
  type SnapshotManifest,
} from '@docs-hub/shared'
import type { QueryClient } from '@tanstack/react-query'
import { SYNC_META_HEADER, SYNC_PAGE_BUDGET_BYTES, type SyncUploadMeta } from '../../../gate/src/sync-protocol'
import { ApiError, request } from './api'
import { answerLost, errorText, OutcomeUnknown, readNow, whenOnline } from './api-access'
import { snapshotsPath, snapshotsQuery } from './api-snapshots'
import { type BackupCopies, type BackupCopy, BackupFileError, type BackupReply } from './backup-file'
import { askWorker } from './read-files'

// Bringing the saved data of a page back from a backup (issue #64; contract in @docs-hub/shared snapshots.ts).

const importPath = (slug: string) => `${snapshotsPath(slug)}/import`

export interface OpenedBackup extends BackupCopies {
  /** The hub's when the file was read: what was left out depends on them, and so does the warning about the customer. */
  rules: SnapshotImportRules
}

/** Reads the picked files; rejects with BackupFileError, or with ApiError when the page takes no copy. */
export async function openBackup(slug: string, files: readonly File[], signal: AbortSignal): Promise<OpenedBackup> {
  const rules = SnapshotImportRulesSchema.parse(await whenOnline(() => request(importPath(slug), { signal })))
  const worker = new Worker(new URL('./backup-file.worker.ts', import.meta.url), { type: 'module' })
  const reply = await askWorker<BackupReply>(worker, { files, slug, excluded: rules.excluded }, signal)
  if (!reply.ok) throw new BackupFileError(reply.code)
  return { copies: reply.copies, refused: reply.refused, rules }
}

/**
 * Why the data may not be the current customer's. `other`: the page belonged to somebody else. `earlier`: it has been
 * removed or given away since. `unknown`: the backup does not say whose it was.
 */
export type OwnerDoubt = 'other' | 'earlier' | 'unknown'

export function ownerDoubt({ id, customer }: SnapshotManifest, rules: SnapshotImportRules): OwnerDoubt | null {
  if (customer !== undefined && customer !== rules.customer) return 'other'
  if (id <= rules.reset) return 'earlier'
  return customer === undefined ? 'unknown' : null
}

/**
 * Whether the page's copies and this one exceed its budget. Then the first chunk deletes the oldest ones (makeRoom in
 * apps/gate/src/server/sync-store.ts), whether the others arrive or not. The copy in use stays.
 */
export const makesRoom = (snapshots: readonly PageSnapshot[], copy: Pick<BackupCopy, 'size'>): boolean =>
  snapshots.reduce((sum, { size }) => sum + size, copy.size) > SYNC_PAGE_BUDGET_BYTES

/** One upload; the caller keeps it, so that another try goes on where the last one stopped. */
export interface ImportUpload {
  id: string
  /** The chunk to send next. */
  next: number
  /** The copy in use when the owner agreed to replace it. */
  baseVersion: number | null
}

export const newUpload = (current: PageSnapshot | undefined): ImportUpload => ({
  id: crypto.randomUUID(),
  next: 0,
  baseVersion: current?.id ?? null,
})

/**
 * Sends the copy, one chunk per request, then reads the list and shows it. Until the last chunk is there the
 * hub changes nothing; what an interrupted upload leaves behind it deletes after an hour. When the answer to the last one
 * is lost, the list read again tells whether the copy is there. Resolves to whether it is in use: a device can have sent a
 * newer one before another try.
 */
export async function importCopy(
  queryClient: QueryClient,
  slug: string,
  { copy, rules, upload }: { copy: BackupCopy; rules: SnapshotImportRules; upload: ImportUpload },
  onProgress: (share: number) => void,
): Promise<boolean> {
  const { chunks, size, checksum } = copy
  const exclude = await excludeFingerprint(rules.excluded)
  for (; upload.next < chunks.length; upload.next += 1) {
    onProgress(upload.next / chunks.length)
    const chunk = chunks[upload.next] as BackupCopy['chunks'][number]
    const meta: Omit<SyncUploadMeta, 'deviceId' | 'createdAt' | 'edited' | 'reason'> = {
      ...{ v: 1, upload: upload.id, idx: upload.next, count: chunks.length, size, checksum },
      ...{ chunkSize: chunk.bytes.size, chunkChecksum: chunk.checksum },
      ...{ baseVersion: upload.baseVersion, reset: rules.reset, ...(exclude && { exclude }) },
    }
    const headers = { [SYNC_META_HEADER]: JSON.stringify(meta), 'Content-Type': 'text/plain;charset=UTF-8' }
    try {
      await whenOnline(() => request(importPath(slug), { method: 'POST', headers, body: chunk.bytes }))
    } catch (error) {
      // Refused: this upload leads nowhere, the next try starts over. Otherwise the chunk can simply be sent again.
      if (error instanceof ApiError && error.status < 500) Object.assign(upload, { id: crypto.randomUUID(), next: 0 })
      // Without the last chunk nothing has changed.
      if (upload.next < chunks.length - 1 || !answerLost(error)) throw error
      const list = await readNow<PageSnapshots>(queryClient, snapshotsQuery(slug)).catch(() => undefined)
      const stored = list?.snapshots.find((snapshot) => snapshot.checksum === checksum)
      if (!stored) throw new OutcomeUnknown(list !== undefined, error)
      return stored.current
    }
  }
  // The hub has it. Without the list nobody can tell whether a device has sent a newer one since.
  const saved = await readNow<PageSnapshots>(queryClient, snapshotsQuery(slug)).catch((error: unknown) => {
    throw new OutcomeUnknown(false, error)
  })
  return saved.snapshots[0]?.checksum === checksum
}

/** The page changed after the file was read: what was read no longer fits it. */
export const mustReadAgain = (error: unknown) =>
  error instanceof ApiError && ['exclude_changed', 'page_reset'].includes(error.code)

const REFUSALS: Record<string, string> = {
  sync_off: 'Trang đang tắt đồng bộ nên các thiết bị không nhận được dữ liệu. Bật đồng bộ cho trang rồi nạp.',
  exclusions_unknown:
    'Hub chưa ghi lại được danh sách dữ liệu chỉ nằm trên thiết bị của trang này. Việc đó tự chạy 15 phút một lần, hãy thử lại sau.',
  exclude_changed: 'Danh sách dữ liệu chỉ nằm trên thiết bị của trang vừa thay đổi. Hãy chọn lại file sao lưu.',
  page_reset: 'Trang vừa bị gỡ hoặc được giao cho khách hàng khác. Hãy chọn lại file sao lưu để xem lại.',
  daily_limit: 'Hub đã dùng hết lượt lưu dữ liệu của hôm nay cho mọi trang. Thử lại sau 07:00 sáng.',
  no_space: 'Hub không còn chỗ: dữ liệu đã lưu của mọi trang đã tới mức tối đa.',
  unknown_upload: 'Lần nạp trước đã quá hạn. Bấm lại để nạp từ đầu.',
}

/** Vietnamese text for a failed request; `fallback` says what did not work. */
export function importErrorText(error: unknown, fallback: string): string {
  return (error instanceof ApiError && REFUSALS[error.code]) || errorText(error, fallback, 'bản này đã được nạp chưa')
}

/**
 * Vietnamese text for a copy that was not brought back. `share` of it had arrived; with `isOverBudget` (makesRoom) the
 * first chunk costs older copies, also one whose answer is missing.
 */
export function sendErrorText(
  error: unknown,
  { share, isOverBudget }: { share: number; isOverBudget: boolean },
): string {
  const text = importErrorText(error, 'Không nạp được bản này. Các thiết bị vẫn dùng dữ liệu như trước.')
  const isRefused = error instanceof ApiError && error.code in REFUSALS
  const mayHaveBegun = share > 0 || (answerLost(error) && !isRefused)
  return isOverBudget && mayHaveBegun ? `${text} Các bản cũ nhất của trang có thể đã bị xoá để nhường chỗ.` : text
}
