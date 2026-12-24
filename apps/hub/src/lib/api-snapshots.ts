import { formatDateTime, type PageSnapshot, type PageSnapshots, PageSnapshotsSchema } from '@docs-hub/shared'
import { type QueryClient, queryOptions } from '@tanstack/react-query'
import { ApiError, request, sendJson } from './api'
import { errorText, readNow, sendChecked } from './api-access'
import { ChecksumError, readPayload } from './api-backup'

// The saved app data of a page (T5.3; contract in @docs-hub/shared snapshots.ts).

export const snapshotsPath = (slug: string) => `/api/pages/${encodeURIComponent(slug)}/snapshots`

/** Of every mutation that puts a copy in use: a second one meanwhile would take back what the owner chose first. */
export const copyChangeKey = (slug: string) => ['pages', slug, 'snapshots', 'change']

export const snapshotsQuery = (slug: string) =>
  queryOptions({
    queryKey: ['pages', slug, 'snapshots'],
    queryFn: async ({ signal }) => PageSnapshotsSchema.parse(await request(snapshotsPath(slug), { signal })),
    retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
  })

/**
 * Makes a copy the one every device gets, and shows the list after it. When the answer is lost, the list read again
 * tells whether the copy is in use now.
 */
export async function reuseSnapshot(queryClient: QueryClient, slug: string, id: number): Promise<void> {
  const saved = await sendChecked(
    async () => PageSnapshotsSchema.parse(await sendJson('POST', `${snapshotsPath(slug)}/${id}/use`)),
    () => readNow<PageSnapshots>(queryClient, snapshotsQuery(slug)),
    (list) => (list.snapshots.find((snapshot) => snapshot.current)?.id === id ? list : undefined),
  )
  await showSnapshots(queryClient, slug, saved)
}

/** Puts the list after a change on screen. */
export async function showSnapshots(queryClient: QueryClient, slug: string, saved: PageSnapshots): Promise<void> {
  const { queryKey } = snapshotsQuery(slug)
  // An answer asked for before the change must not replace the list after it.
  await queryClient.cancelQueries({ queryKey })
  queryClient.setQueryData(queryKey, saved)
}

/**
 * The data of a copy, as a file to save. The type is not JSON on purpose: a browser that opens the file instead of
 * saving it must not show a page's data on the hub's origin.
 */
export async function downloadSnapshot(
  snapshot: PageSnapshot,
  onProgress: (bytes: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  let received = 0
  const payload = await readPayload(
    snapshot,
    (count) => {
      received += count
      onProgress(received)
    },
    signal,
  )
  return new Blob([payload], { type: 'application/octet-stream' })
}

/** `so-tay-du-lieu-2026-12-13-08h00.json`, with the time the copy arrived, as the list shows it. */
export function snapshotFileName(slug: string, { receivedAt }: PageSnapshot): string {
  const [date = '', time = ''] = formatDateTime(receivedAt).split(' ')
  return `${slug}-du-lieu-${date.split('/').reverse().join('-')}-${time.replace(':', 'h')}.json`
}

/** The gate has made room for newer copies since the list was loaded. */
export const isPruned = (error: unknown) => error instanceof ApiError && error.code === 'snapshot_not_found'

/**
 * Vietnamese text for a failed request about one copy; `fallback` says what did not work, `question` what is not known
 * when the answer was lost.
 */
export function snapshotErrorText(error: unknown, fallback: string, question?: string): string {
  if (error instanceof ChecksumError) {
    return 'Dữ liệu tải về không khớp mã kiểm tra nên không tạo file. Vui lòng thử lại.'
  }
  if (isPruned(error)) return `${fallback} Bản này vừa được dọn đi để nhường chỗ cho bản mới hơn.`
  return errorText(error, fallback, question)
}
