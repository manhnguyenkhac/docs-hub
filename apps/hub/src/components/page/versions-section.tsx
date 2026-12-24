import { type CatalogPage, formatDateTime, type PageVersion, runningCommit } from '@docs-hub/shared'
import { useIsMutating } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Section } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { RestoreDialog } from '@/components/versions/restore-dialog'
import { VersionItem } from '@/components/versions/version-item'
import { restoreKey } from '@/lib/api-versions'
import { accessResetText } from '@/lib/customer-outcome'
import { failedRestoreMessage, loadErrorMessage } from '@/lib/versions/errors'
import { deployState, unsettledCommits } from '@/lib/versions/history'
import { useFocusAdded, useHistoryFold } from '@/lib/versions/history-fold'
import { aboutVersion, PROGRESS_TEXT } from '@/lib/versions/labels'
import { type DeployProgress, useFollowedVersions } from '@/lib/versions/use-followed-versions'
import { type LeftRestore, useLeftRestore, useTellRestores } from '@/lib/versions/use-left-restore'

/** The history of a page (T4.3): every version, which one visitors get, and the way to compare and restore. */
export function VersionsSection({ page }: { page: CatalogPage }) {
  return (
    <Section id="versions-heading" title="Phiên bản">
      <VersionHistory page={page} />
    </Section>
  )
}

/** What became of the version a restore made, in words. */
function restoredMessage(source: PageVersion | null, progress: DeployProgress | 'gone', note: string | null): string {
  const name = source ? `bản ${formatDateTime(source.createdAt)}` : 'bản đã chọn'
  // What became of the access when the restore gave the page to another customer.
  const after = note ? ` ${note}` : ''
  if (progress === 'live') return `Đã khôi phục: trang đang chạy nội dung của ${name}.${after}`
  const next = progress === 'gone' ? 'Trang vẫn ở trạng thái Đã gỡ.' : PROGRESS_TEXT[progress]
  return `Đã tạo phiên bản mới từ ${name}. ${next}${after}`
}

/** The failure of a restore that has no dialog any more; `source` is null when its version is not on the screen. */
function leftFailure(left: LeftRestore | null, source: PageVersion | null, gone: boolean): string | null {
  if (left?.status !== 'failed') return null
  const { error, sent, unclear } = left
  const message = failedRestoreMessage(error, { sent, chosen: sent, unclear }, gone)
  return source ? aboutVersion(source, message) : message
}

function VersionHistory({ page }: { page: CatalogPage }) {
  const { slug } = page
  // The version stays set while the dialog closes, so that its text does not disappear before the dialog does.
  const [restoring, setRestoring] = useState<{ version: PageVersion; open: boolean } | null>(null)
  const [answered, setAnswered] = useState<{ source: PageVersion; commit: string; note: string | null } | null>(null)
  // A page that was taken down answers 410 to everyone, whatever was deployed.
  const gone = page.visibility === 'gone'
  // The dialog of a running restore may be closed: no other one opens before it ends.
  const restoreRunning = useIsMutating({ mutationKey: restoreKey(slug) }) > 0
  // One that was started before this screen was left has no dialog here. The next one that is made takes its place.
  const left = useLeftRestore(slug)
  const made = answered ?? (left?.status === 'done' ? left : null)
  const { list, versions, stopped } = useFollowedVersions(slug, (loaded) =>
    unsettledCommits(loaded, Date.now(), gone ? undefined : made?.commit),
  )
  useTellRestores(slug, versions.length > 0)
  const leftSource = versions.find(({ commit }) => commit === left?.source) ?? null
  const leftNote = left?.status === 'done' && left.accessReset ? accessResetText(left.accessReset, gone) : null
  const running = gone ? null : runningCommit(versions)
  const { shown, folded, unfold } = useHistoryFold(slug, versions, [running, left?.source])
  const items = useRef<HTMLUListElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const focusAdded = useFocusAdded(items, moreButton, versions, shown)

  if (list.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-3">
        <span className="sr-only">Đang tải danh sách phiên bản…</span>
        {[0, 1, 2].map((key) => (
          <div key={key} className="h-24 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none" />
        ))}
      </div>
    )
  }
  if (!list.data) {
    return (
      <>
        <ErrorAlert message={loadErrorMessage(list.error, 'danh sách phiên bản')} />
        <Button
          variant="outline"
          className="mt-3 min-h-11 px-4"
          disabled={list.isFetching}
          onClick={() => void list.refetch()}
        >
          Thử lại
        </Button>
      </>
    )
  }
  if (versions.length === 0) {
    return (
      <div className="rounded-2xl border border-border border-dashed p-6 text-center">
        <p className="font-medium">Chưa có phiên bản nào.</p>
        <p className="mt-1 text-muted-foreground text-sm">Phiên bản đầu tiên hiện ở đây sau lần đăng đầu tiên.</p>
      </div>
    )
  }

  let message = stopped ? PROGRESS_TEXT.stopped : null
  if (left?.status === 'running') message = 'Đang khôi phục một phiên bản. Kết quả sẽ hiện ở đây.'
  if (made) {
    const state = deployState(versions, made.commit)
    const progress = gone ? 'gone' : stopped && state === 'waiting' ? 'stopped' : state
    const { source, note } = answered ?? { source: leftSource, note: leftNote }
    message = restoredMessage(source, progress, note)
  }
  /** The version that the running restore brings back. */
  const bringingBack = left?.status === 'running' ? left.source : restoring?.version.commit
  return (
    <>
      <div role="status">
        {message && <p className="mb-3 rounded-lg border border-border bg-muted/60 p-3 text-sm">{message}</p>}
      </div>
      <ul
        ref={items}
        className="min-w-0 divide-y divide-border rounded-2xl border border-border bg-card text-card-foreground"
      >
        {versions.slice(0, shown).map((version, index) => (
          <VersionItem
            key={version.commit}
            slug={slug}
            version={version}
            running={version.commit === running}
            previous={versions[index + 1]}
            hasPrevious={index + 1 < versions.length || list.hasNextPage}
            restoring={restoreRunning ? (version.commit === bringingBack ? 'this' : 'other') : null}
            onRestore={() => setRestoring({ version, open: true })}
          />
        ))}
      </ul>
      <ErrorAlert
        message={
          list.isError
            ? loadErrorMessage(list.error, list.isFetchNextPageError ? 'các phiên bản cũ hơn' : 'trạng thái mới nhất')
            : null
        }
        className="mt-3 empty:mt-0"
      />
      <ErrorAlert message={leftFailure(left, leftSource, gone)} className="mt-3 empty:mt-0" />
      {(folded || list.hasNextPage) && (
        <Button
          ref={moreButton}
          variant="outline"
          className="mt-3 min-h-11 w-full px-4"
          disabled={list.isFetchingNextPage}
          focusableWhenDisabled
          onClick={() => {
            focusAdded()
            unfold()
            // The loaded ones first; the next press loads more.
            if (!folded) void list.fetchNextPage()
          }}
        >
          {list.isFetchingNextPage ? 'Đang tải…' : 'Xem thêm phiên bản cũ'}
        </Button>
      )}
      {restoring && (
        <RestoreDialog
          key={restoring.version.commit}
          slug={slug}
          version={restoring.version}
          gone={gone}
          isApp={page.type === 'app'}
          open={restoring.open}
          onClose={() => setRestoring({ ...restoring, open: false })}
          onRestored={(commit, note) => setAnswered({ source: restoring.version, commit, note })}
        />
      )}
    </>
  )
}
