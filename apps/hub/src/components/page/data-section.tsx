import type { CatalogPage, PageSnapshot, PageSnapshots } from '@docs-hub/shared'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Download, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorAlert } from '@/components/error-alert'
import { ExclusionNames } from '@/components/publish/delete-copies'
import { Notice } from '@/components/publish/notice'
import { Section } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { CHECK_AGAIN, errorText, readSince } from '@/lib/api-access'
import {
  copyChangeKey,
  downloadSnapshot,
  isPruned,
  reuseSnapshot,
  snapshotErrorText,
  snapshotFileName,
  snapshotsQuery,
} from '@/lib/api-snapshots'
import { backupTimeText, detailsText, timeText } from './copy-text'
import { ImportCopy } from './import-copy'

const TITLE = 'Dữ liệu đã lưu'
const HEADING_ID = 'data-heading'

/** The copies of the app data that the page's devices sent (T5.3): saving one to a file, or going back to it. */
export function DataSection({ page: { slug } }: { page: CatalogPage }) {
  const saved = useQuery(snapshotsQuery(slug))
  if (saved.isPending) return <SlowLoading />
  // Most pages keep no data in the browser.
  if (saved.data && !saved.data.sync && saved.data.snapshots.length === 0) return null

  const failed = saved.data ? 'Không cập nhật được danh sách.' : 'Không tải được danh sách dữ liệu đã lưu.'
  return (
    <Section id={HEADING_ID} title={TITLE}>
      {saved.isError && (
        <div className="mb-4">
          <ErrorAlert message={errorText(saved.error, failed)} />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={saved.isFetching}
            onClick={() => void saved.refetch()}
          >
            {saved.data ? CHECK_AGAIN : 'Thử lại'}
          </Button>
        </div>
      )}
      {saved.data && <SavedCopies key={slug} slug={slug} saved={saved.data} />}
    </Section>
  )
}

/** Only the answer tells whether the page has data at all, so a section that may vanish again appears after a while. */
function SlowLoading() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 600)
    return () => clearTimeout(timer)
  }, [])
  if (!slow) return null
  return (
    <Section id={HEADING_ID} title={TITLE}>
      <div aria-busy="true" className="h-28 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
        <span className="sr-only">Đang tải danh sách dữ liệu đã lưu…</span>
      </div>
    </Section>
  )
}

function SavedCopies({ slug, saved }: { slug: string; saved: PageSnapshots }) {
  const { missingExclusions = [], snapshots } = saved
  const isPaused = missingExclusions.length > 0
  /** Devices send and receive data now. */
  const sync = saved.sync && !isPaused
  const queryClient = useQueryClient()
  const refresh = () => void queryClient.invalidateQueries({ queryKey: snapshotsQuery(slug).queryKey })
  const [asking, setAsking] = useState<PageSnapshot | null>(null)
  /** The change made last, in a sentence. */
  const [done, setDone] = useState<{ text: string; isOvertaken?: boolean } | null>(null)
  const result = useRef<HTMLParagraphElement>(null)
  const isChanging = useIsMutating({ mutationKey: copyChangeKey(slug) }) > 0
  const reuse = useMutation({
    mutationKey: copyChangeKey(slug),
    mutationFn: (snapshot: PageSnapshot) => reuseSnapshot(queryClient, slug, snapshot.id),
    onSuccess: (_, snapshot) => {
      setDone({ text: `Đã chuyển sang bản “${timeText(snapshot)}”.` })
      setAsking(null)
    },
    // The list is out of date: the copy was pruned, or the change was made and only its answer got lost.
    onError: refresh,
  })
  const failure = reuse.isError
    ? snapshotErrorText(
        readSince(queryClient, snapshotsQuery(slug).queryKey, reuse.error, reuse.submittedAt),
        'Không dùng lại được bản này.',
        'bản này đã được dùng chưa',
      )
    : null
  /** A failure that came after the dialog was closed, shown in the section and focused like a success. */
  const failedLater = asking ? null : failure
  const failed = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (failedLater) failed.current?.focus()
  }, [failedLater])

  // The copy has moved to the top of the list, away from where the owner was, and its button is gone.
  useEffect(() => {
    if (done) result.current?.focus()
  }, [done])

  /** What the devices do after a change; shown before it. */
  const effect = (
    <>
      <p>
        {sync
          ? 'Mọi thiết bị của bạn nhận bản này ở lần mở trang tiếp theo, thay cho dữ liệu đang có trên thiết bị.'
          : `Trang đang ${isPaused ? 'tạm dừng' : 'tắt'} đồng bộ, nên các thiết bị chỉ nhận bản này sau khi trang đồng bộ lại.`}
      </p>
      {sync && (
        <p>
          Nếu trang đang mở ở thiết bị nào, hãy tải lại trang đó trước khi sửa tiếp, vì bản sửa sau cùng luôn được dùng.
        </p>
      )}
    </>
  )

  return (
    <>
      {isPaused && (
        <div className="mb-3">
          <Notice tone="warning">
            <p className="font-medium">Đồng bộ của trang đang tạm dừng.</p>
            <p className="mt-2">
              page.json của bản mới nhất thiếu những tên này trong danh sách dữ liệu chỉ nằm trên thiết bị
              (syncExclude):
            </p>
            <ExclusionNames names={missingExclusions} />
            <p>Hub chặn đồng bộ để phần đó không bị gửi lên. Dữ liệu trên các thiết bị vẫn còn nguyên, chưa mất gì.</p>
            <p className="mt-2">
              Để đồng bộ chạy lại: ở mục Thông tin mô tả, bấm “Sửa thông tin” rồi “Lưu thông tin”. Hub ghi lại các tên
              này vào page.json. Muốn bỏ hẳn một tên thì đăng một bản tắt đồng bộ đã không còn tên đó, rồi mới đăng bản
              bật lại.
            </p>
          </Notice>
        </div>
      )}
      <p className="text-muted-foreground text-sm">
        {sync
          ? 'Dữ liệu nhập trong trang, do các thiết bị của bạn gửi lên. Khi hai thiết bị cùng sửa, bản sửa sau được dùng, bản kia vẫn nằm ở đây. Hub giữ nhiều nhất khoảng 30 bản gần nhất.'
          : `${isPaused ? 'Hiện giờ' : 'Trang đang tắt đồng bộ:'} các thiết bị không gửi và không nhận dữ liệu.${
              snapshots.length > 0 ? ' Đây là các bản đã gửi lên trước đó.' : ''
            }`}
      </p>
      <p
        ref={result}
        role="status"
        tabIndex={-1}
        className="mt-3 rounded-lg border border-border bg-muted/60 p-3 text-sm outline-none empty:sr-only"
      >
        {done &&
          `${done.text} ${
            done.isOvertaken
              ? 'Nhưng một thiết bị vừa gửi bản mới hơn, và bản đó đang được dùng. Muốn dùng bản vừa nạp thì bấm “Dùng lại bản này” trong danh sách.'
              : sync
                ? 'Các thiết bị của bạn nhận bản này ở lần mở trang tiếp theo.'
                : 'Các thiết bị nhận bản này sau khi trang đồng bộ lại.'
          }`}
      </p>
      {/* The dialog was closed before the answer came. */}
      <div ref={failed} tabIndex={-1} className="rounded-lg focus-visible:outline-2 focus-visible:outline-foreground">
        <ErrorAlert message={failedLater} className="mt-3 empty:mt-0" />
      </div>
      {snapshots.length === 0 ? (
        <div className="mt-3 rounded-2xl border border-border border-dashed p-6 text-center">
          <p className="font-medium">Chưa có bản nào.</p>
          {sync && (
            <p className="mt-1 text-muted-foreground text-sm">
              Bản đầu tiên được gửi lên khi bạn đăng nhập và mở trang này.
            </p>
          )}
        </div>
      ) : (
        <>
          <p className="mt-2 text-muted-foreground text-sm">
            File tải về không được mã hoá: ai mở được file đều đọc được dữ liệu.
          </p>
          <ul
            aria-label="Các bản dữ liệu"
            className="mt-3 min-w-0 divide-y divide-border rounded-2xl border border-border bg-card text-card-foreground"
          >
            {snapshots.map((snapshot) => (
              <SavedCopy
                key={snapshot.id}
                slug={slug}
                snapshot={snapshot}
                locked={isChanging}
                reusing={reuse.isPending && reuse.variables?.id === snapshot.id}
                onReuse={() => setAsking(snapshot)}
                onRefresh={refresh}
              />
            ))}
          </ul>
        </>
      )}
      <ConfirmDialog
        open={asking !== null}
        title="Dùng lại bản này?"
        confirmLabel="Dùng lại"
        pendingLabel="Đang chuyển…"
        pending={reuse.isPending}
        error={failure}
        onConfirm={() => asking && reuse.mutate(asking)}
        onClose={() => {
          setAsking(null)
          // An answer that is still on its way is shown in the section.
          if (!reuse.isPending) reuse.reset()
        }}
      >
        {asking && (
          // The text of the dialog is grey: on the grey box it would fall below 4.5:1.
          <p className="rounded-lg bg-muted p-3 text-foreground [overflow-wrap:anywhere]">
            <span className="block font-medium text-foreground">{timeText(asking)}</span>
            {detailsText(asking)}
          </p>
        )}
        {effect}
        <p>Bản đang dùng hiện nay vẫn nằm trong danh sách này.</p>
      </ConfirmDialog>
      {saved.sync ? (
        <ImportCopy
          slug={slug}
          saved={saved}
          effect={effect}
          onImported={({ manifest }, isCurrent) =>
            setDone({ text: `Đã nạp bản “${backupTimeText(manifest)}” từ bản sao lưu.`, isOvertaken: !isCurrent })
          }
        />
      ) : (
        <p className="mt-3 text-muted-foreground text-sm">Muốn nạp dữ liệu từ bản sao lưu thì bật đồng bộ trước.</p>
      )}
    </>
  )
}

const BADGE =
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-foreground text-xs [&_svg]:size-3.5 [&_svg]:shrink-0'

function SavedCopy({
  slug,
  snapshot,
  locked,
  reusing,
  onReuse,
  onRefresh,
}: {
  slug: string
  snapshot: PageSnapshot
  /** A copy is being put in use, from the list or from a backup. */
  locked: boolean
  /** This copy is being put in use, also after its dialog was closed. */
  reusing: boolean
  onReuse: () => void
  onRefresh: () => void
}) {
  const link = useRef<HTMLAnchorElement>(null)
  const controller = useRef<AbortController>(null)
  const [received, setReceived] = useState(0)
  const download = useMutation({
    mutationFn: async () => {
      controller.current = new AbortController()
      setReceived(0)
      return URL.createObjectURL(await downloadSnapshot(snapshot, setReceived, controller.current.signal))
    },
  })
  const url = download.data
  const name = `${timeText(snapshot)}, ${detailsText(snapshot)}`

  // Leaving the screen stops the download.
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!url) return
    // The browser saves the file by itself; the link stays for one that blocks that.
    link.current?.click()
    return () => URL.revokeObjectURL(url)
  }, [url])

  return (
    <li className="min-w-0 p-4">
      <p className="font-medium text-sm leading-snug">{timeText(snapshot)}</p>
      <p className="mt-1 text-muted-foreground text-sm [overflow-wrap:anywhere]">{detailsText(snapshot)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
        {snapshot.current && (
          <span
            className={`${BADGE} border-emerald-600/50 bg-emerald-500/10 [&_svg]:text-emerald-700 dark:[&_svg]:text-emerald-400`}
          >
            <CircleCheck aria-hidden="true" />
            Đang dùng
          </span>
        )}
        {snapshot.backedUp && <span className={`${BADGE} border-border bg-muted/60`}>Đã sao lưu</span>}
      </div>
      <div className="mt-2 -mb-1 flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="min-h-11 px-4"
          aria-label={download.isPending ? undefined : `Tải về: ${name}`}
          disabled={download.isPending}
          onClick={() => download.mutate()}
        >
          <Download aria-hidden="true" />
          {download.isPending ? `Đang tải… ${Math.floor((received / Math.max(snapshot.size, 1)) * 100)}%` : 'Tải về'}
        </Button>
        {!snapshot.current && (
          <Button
            variant="ghost"
            className="min-h-11 px-4"
            aria-haspopup="dialog"
            aria-label={`${reusing ? 'Đang chuyển sang' : 'Dùng lại'} bản này: ${name}`}
            disabled={locked}
            // The focus comes back here when the dialog is closed while the change runs.
            focusableWhenDisabled
            onClick={onReuse}
          >
            <RotateCcw aria-hidden="true" />
            {reusing ? 'Đang chuyển…' : 'Dùng lại bản này'}
          </Button>
        )}
      </div>
      <ErrorAlert
        message={download.isError ? snapshotErrorText(download.error, 'Không tải được bản này.') : null}
        className="mt-3 empty:mt-0"
      />
      {isPruned(download.error) && (
        <Button variant="outline" className="mt-2 min-h-11 px-4" onClick={onRefresh}>
          Cập nhật danh sách
        </Button>
      )}
      <p role="status" className="mt-3 text-sm empty:sr-only">
        {url && 'Đã tải xong. Nếu trình duyệt chưa tự lưu, dùng nút bên dưới.'}
      </p>
      {url && (
        <a
          ref={link}
          href={url}
          download={snapshotFileName(slug, snapshot)}
          className={buttonVariants({ variant: 'outline', className: 'mt-2 min-h-11 px-4' })}
        >
          Lưu file
        </a>
      )}
    </li>
  )
}
