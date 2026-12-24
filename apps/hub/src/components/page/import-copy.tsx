import type { PageSnapshots } from '@docs-hub/shared'
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { FileArchive, Upload } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DisclosureSummary } from '@/components/disclosure-summary'
import { ErrorAlert } from '@/components/error-alert'
import { CHOICE_CLASS, FOCUS_RING } from '@/components/form-styles'
import { ExclusionNames } from '@/components/publish/delete-copies'
import { FieldError } from '@/components/publish/field'
import { Notice } from '@/components/publish/notice'
import { FileButton } from '@/components/publish/source-picker'
import { Button, buttonVariants } from '@/components/ui/button'
import { readSince } from '@/lib/api-access'
import {
  type ImportUpload,
  importCopy,
  importErrorText,
  makesRoom,
  mustReadAgain,
  newUpload,
  type OpenedBackup,
  type OwnerDoubt,
  openBackup,
  ownerDoubt,
  sendErrorText,
} from '@/lib/api-import'
import { copyChangeKey, snapshotsQuery } from '@/lib/api-snapshots'
import { type BackupCopy, BackupFileError, backupFileErrorText } from '@/lib/backup-file'
import { UnzipError } from '@/lib/unzip'
import { SYNC_KEEP_SNAPSHOTS, SYNC_PAGE_BUDGET_BYTES } from '../../../../gate/src/sync-protocol'
import { backupDetailsText, backupTimeText, timeText } from './copy-text'

const SHOWN_NAMES = 5

const customerText = (name: string | null | undefined) => (name ? `là của “${name}”` : 'không thuộc khách hàng nào')

const DOUBTS: Record<OwnerDoubt, string> = {
  other: 'Nếu đó không chỉ là tên cũ của cùng một khách hàng, thì đây là dữ liệu của khách hàng khác.',
  earlier:
    'Bản này có từ trước lần trang bị gỡ hoặc được giao cho khách hàng khác, nên có thể là dữ liệu của khách hàng cũ.',
  unknown:
    'Bản sao lưu này không ghi trang thuộc khách hàng nào lúc đó. Nếu trang từng đổi khách hàng, đây có thể là dữ liệu của khách hàng cũ.',
}
/** Only the owner's devices get the data (visitors with a link or a password never do), but nothing asks a second time. */
const DOUBT_EFFECT =
  'Nạp vào thì dữ liệu này hiện trong trang trên mọi thiết bị của bạn. Từ lần sao lưu tiếp theo, nó được ghi theo khách hàng hiện nay của trang, nên lần nạp sau sẽ không hỏi lại.'

const readErrorText = (error: unknown) =>
  error instanceof BackupFileError || error instanceof UnzipError
    ? backupFileErrorText(error.code)
    : importErrorText(error, 'Không đọc được bản sao lưu.')

/** Brings the page's data back from a backup, as the copy every device gets (issue #64). */
export function ImportCopy({
  slug,
  saved,
  effect,
  onImported,
}: {
  slug: string
  saved: PageSnapshots
  /** What the devices do after the change. */
  effect: ReactNode
  /** `isCurrent`: false when a device sent a newer copy meanwhile. */
  onImported: (copy: BackupCopy, isCurrent: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState<BackupCopy | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [missing, setMissing] = useState(false)
  const [share, setShare] = useState(0)
  const checkbox = useRef<HTMLInputElement>(null)
  const id = useId()

  const controller = useRef<AbortController>(null)
  // Leaving the screen stops the reading.
  useEffect(() => () => controller.current?.abort(), [])
  const read = useMutation({
    mutationFn: (files: File[]) => {
      controller.current?.abort()
      controller.current = new AbortController()
      return openBackup(slug, files, controller.current.signal)
    },
  })
  const opened = read.data

  /** The upload of the copy that was tried last: another try goes on with it. */
  const upload = useRef<{ copy: BackupCopy; state: ImportUpload }>(null)
  const { queryKey } = snapshotsQuery(slug)
  const isChanging = useIsMutating({ mutationKey: copyChangeKey(slug) }) > 0
  const send = useMutation({
    mutationKey: copyChangeKey(slug),
    mutationFn: async ({ copy, rules }: { copy: BackupCopy; rules: OpenedBackup['rules']; isOverBudget: boolean }) => {
      if (upload.current?.copy !== copy) upload.current = { copy, state: newUpload(saved.snapshots[0]) }
      return importCopy(queryClient, slug, { copy, rules, upload: upload.current.state }, setShare)
    },
    onSuccess: (isCurrent, { copy }) => {
      setAsking(null)
      read.reset()
      onImported(copy, isCurrent)
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey })
      if (!mustReadAgain(error)) return
      setAsking(null)
      read.reset()
    },
  })
  const failure = send.isError
    ? sendErrorText(readSince(queryClient, queryKey, send.error, send.submittedAt), {
        share,
        isOverBudget: send.variables.isOverBudget,
      })
    : null
  const sending = `Đang nạp… ${Math.floor(share * 100)}%`

  /** A failure that came after the dialog was closed, or that closed it. */
  const failedLater = asking ? null : failure
  const details = useRef<HTMLDetailsElement>(null)
  const failed = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!failedLater || !details.current) return
    details.current.open = true
    failed.current?.focus()
  }, [failedLater])

  const isOverBudget = asking !== null && makesRoom(saved.snapshots, asking)
  const doubt = asking && opened ? ownerDoubt(asking.manifest, opened.rules) : null

  const confirm = () => {
    if (!asking || !opened) return
    if (doubt && !agreed) {
      setMissing(true)
      checkbox.current?.focus()
      return
    }
    send.mutate({ copy: asking, rules: opened.rules, isOverBudget })
  }

  return (
    <details ref={details} className="mt-3 min-w-0 rounded-2xl border border-border px-4 py-1">
      <DisclosureSummary>Nạp từ bản sao lưu</DisclosureSummary>
      <div className="flex min-w-0 flex-col gap-3 pt-1 pb-3 text-sm">
        <p className="text-muted-foreground">
          Chọn file .zip đã tải bằng nút “Tải bản sao lưu” ở Cài đặt, hoặc file .zip tải từ repo docs-hub-backup trên
          GitHub. Cũng có thể chọn cùng lúc manifest.json và các file payload của trang trong repo đó. File chỉ được đọc
          trên máy này; hub chỉ nhận phần của trang đang mở, sau khi bạn xác nhận. Chỉ dùng file do chính bạn tải về.
        </p>
        <fieldset disabled={read.isPending || send.isPending} className="min-w-0">
          <legend className="sr-only">File sao lưu</legend>
          <FileButton
            multiple
            onPick={(files) => {
              send.reset()
              read.mutate(files)
            }}
            className={buttonVariants({
              variant: 'outline',
              className: 'has-disabled:pointer-events-none has-disabled:opacity-50',
            })}
          >
            <FileArchive aria-hidden="true" />
            Chọn file sao lưu
          </FileButton>
        </fieldset>
        <p role="status" className="text-muted-foreground empty:sr-only">
          {read.isPending && 'Đang đọc bản sao lưu…'}
          {opened && `Tìm thấy ${opened.copies.length} bản dữ liệu của trang này.`}
        </p>
        <ErrorAlert message={read.isError ? readErrorText(read.error) : null} className="empty:sr-only" />
        <div ref={failed} tabIndex={-1} className={failedLater ? FOCUS_RING : 'sr-only'}>
          <ErrorAlert message={failedLater} />
        </div>
        {opened && (
          <ul aria-label="Các bản trong file sao lưu" className="min-w-0 divide-y divide-border">
            {opened.copies.map((copy) => {
              const same = saved.snapshots.find(({ checksum }) => checksum === copy.checksum)
              const name = `${backupTimeText(copy.manifest)}, ${backupDetailsText(copy.manifest, copy.size)}`
              const isSending = send.isPending && send.variables.copy === copy
              return (
                <li key={`${copy.manifest.id} ${copy.checksum}`} className="min-w-0 py-3 first:pt-0 last:pb-0">
                  <p className="font-medium leading-snug">{backupTimeText(copy.manifest)}</p>
                  <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">
                    {backupDetailsText(copy.manifest, copy.size)}
                  </p>
                  {same ? (
                    <p className="mt-2">
                      {same.current
                        ? 'Trang đang dùng đúng dữ liệu này, không cần nạp.'
                        : `Bản này vẫn còn trong danh sách ở trên (“${timeText(same)}”): bấm “Dùng lại bản này” ở đó.`}
                    </p>
                  ) : (
                    <Button
                      variant="outline"
                      className="mt-2 min-h-11 px-4"
                      aria-haspopup="dialog"
                      aria-label={isSending ? undefined : `Nạp bản này: ${name}`}
                      disabled={isChanging}
                      // The focus comes back here when the dialog is closed while the copy is sent.
                      focusableWhenDisabled
                      onClick={() => {
                        send.reset()
                        setAgreed(false)
                        setMissing(false)
                        setAsking(copy)
                      }}
                    >
                      <Upload aria-hidden="true" />
                      {isSending ? sending : 'Nạp bản này'}
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {opened && opened.refused > 0 && (
          <Notice tone="warning">
            Trong file còn {opened.refused} bản khác của trang này bị hỏng hoặc không nạp được, không hiện ở đây.
          </Notice>
        )}
      </div>
      <ConfirmDialog
        open={asking !== null}
        title="Nạp bản này?"
        confirmLabel="Nạp"
        pendingLabel={sending}
        pending={send.isPending}
        error={failure}
        onConfirm={confirm}
        onClose={() => {
          setAsking(null)
          // An answer that is still on its way is shown in the section.
          if (!send.isPending && !failedLater) send.reset()
        }}
      >
        {asking && (
          <>
            {/* The text of the dialog is grey: on the grey box it would fall below 4.5:1. */}
            <p className="rounded-lg bg-muted p-3 text-foreground [overflow-wrap:anywhere]">
              <span className="block font-medium">{backupTimeText(asking.manifest)}</span>
              {backupDetailsText(asking.manifest, asking.size)}
            </p>
            {asking.dropped.length > 0 && (
              <div>
                <p>Không nạp những phần trang khai là chỉ nằm trên thiết bị:</p>
                <ExclusionNames names={asking.dropped.slice(0, SHOWN_NAMES)} />
                {asking.dropped.length > SHOWN_NAMES && <p>và {asking.dropped.length - SHOWN_NAMES} mục nữa.</p>}
              </div>
            )}
          </>
        )}
        {effect}
        {saved.snapshots.length === 0 ? (
          <p className="text-foreground">
            Hub chưa có bản nào của trang. Nếu một thiết bị còn dữ liệu, hãy mở trang trên thiết bị đó trước: dữ liệu ở
            đó có thể mới hơn bản sao lưu này.
          </p>
        ) : (
          <p>
            {saved.snapshots.length < SYNC_KEEP_SNAPSHOTS
              ? 'Bản đang dùng hiện nay vẫn nằm trong danh sách của trang.'
              : 'Danh sách của trang đã đầy nên hub có thể xoá bản đang dùng hiện nay để nhường chỗ. Nếu còn cần bản đó, hãy tải về trước.'}
          </p>
        )}
        {isOverBudget && (
          <p className="text-foreground">
            Thêm bản này thì dữ liệu đã lưu của trang vượt {SYNC_PAGE_BUDGET_BYTES / 1_000_000} MB, nên các bản cũ nhất
            bị xoá ngay khi bắt đầu nạp, kể cả khi sau đó nạp không xong. Nếu còn cần bản nào, hãy tải về trước.
          </p>
        )}
        {doubt && (
          <div className="text-foreground">
            <Notice tone="warning">
              <p id={`${id}-doubt`}>
                {doubt === 'other' &&
                  `Bản sao lưu ghi trang này ${customerText(asking?.manifest.customer)}, còn bây giờ trang ${customerText(opened?.rules.customer)}. `}
                {DOUBTS[doubt]} {DOUBT_EFFECT}
              </p>
            </Notice>
            <label className={`${CHOICE_CLASS} mt-2`}>
              <input
                ref={checkbox}
                type="checkbox"
                aria-describedby={`${id}-doubt${missing ? ` ${id}-error` : ''}`}
                aria-invalid={missing || undefined}
                checked={agreed}
                disabled={send.isPending}
                onChange={(event) => {
                  setAgreed(event.target.checked)
                  setMissing(false)
                }}
                className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
              />
              <span className="min-w-0">Tôi đã kiểm tra: dữ liệu này đúng là của trang bây giờ</span>
            </label>
            <FieldError id={`${id}-error`} announce>
              {missing && 'Đánh dấu ô này thì mới tiếp tục được.'}
            </FieldError>
          </div>
        )}
      </ConfirmDialog>
    </details>
  )
}
