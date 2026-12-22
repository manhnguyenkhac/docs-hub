import { type BackupPage, formatDateTime, NEVER_EDITED } from '@docs-hub/shared'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Section } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { errorText } from '@/lib/api-access'
import {
  type Backup,
  type BackupProgress,
  backupFileName,
  backupQuery,
  buildBackup,
  INCOMPLETE_FILE,
} from '@/lib/api-backup'
import { formatBytes } from '@/lib/versions/labels'

const LOAD_FAILED = 'Không tải được danh sách bản sao lưu.'

/** The automatic backups of the pages' app data, and the backup the owner saves to a file. */
export function BackupSection() {
  const backup = useQuery(backupQuery)

  return (
    <Section id="backup-heading" title="Sao lưu">
      <p className="text-muted-foreground text-sm">
        Dữ liệu ứng dụng của các trang có đồng bộ được tự động chép sang repo riêng docs-hub-backup trong vòng 24 giờ
        sau khi thay đổi.
      </p>
      {backup.isPending ? (
        <div aria-busy="true" className="mt-4 h-20 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
          <span className="sr-only">Đang tải danh sách bản sao lưu…</span>
        </div>
      ) : !backup.data ? (
        <div className="mt-4">
          <ErrorAlert message={errorText(backup.error, LOAD_FAILED)} />
          <Button
            variant="outline"
            className="mt-3 min-h-11 px-4"
            disabled={backup.isFetching}
            onClick={() => void backup.refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : backup.data.pages.length === 0 ? (
        <p className="mt-4 text-muted-foreground text-sm">
          Chưa có trang nào gửi dữ liệu ứng dụng. Bản tải về lúc này chỉ có danh mục và cấu hình quyền truy cập.
        </p>
      ) : (
        <ul aria-label="Dữ liệu ứng dụng theo trang" className="mt-4 flex flex-col gap-2">
          {backup.data.pages.map((page) => (
            <PageBackup key={page.slug} page={page} />
          ))}
        </ul>
      )}
      <DownloadBackup />
    </Section>
  )
}

function PageBackup({ page: { title, snapshot, lastBackupAt } }: { page: BackupPage }) {
  return (
    <li className="rounded-xl border border-border p-3 [overflow-wrap:anywhere]">
      <p className="font-medium text-sm">{title}</p>
      <p className="text-muted-foreground text-sm">
        {lastBackupAt ? `Sao lưu lần cuối ${formatDateTime(lastBackupAt)}` : 'Chưa sao lưu lần nào'}
        {snapshot.backedUpAt === null &&
          ` · dữ liệu ${snapshot.createdAt ? `lúc ${formatDateTime(snapshot.createdAt)}` : NEVER_EDITED} (${formatBytes(snapshot.size)}) đang chờ sao lưu`}
      </p>
    </li>
  )
}

/** Names every page whose data is not in the file. */
function MissingPages({ file, missing, pagesTotal }: Omit<Backup, 'file'> & { file: SavedFile | null }) {
  if (missing.length === 0) return null
  return (
    <div className="flex gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-semibold">
          {file
            ? `Bản sao lưu chưa đầy đủ: thiếu dữ liệu ứng dụng của ${missing.length}/${pagesTotal} trang.`
            : 'Không tạo file: không tải được dữ liệu ứng dụng của trang nào.'}
        </p>
        <ul className="mt-1 list-disc pl-4">
          {missing.map(({ slug, title, reason }) => (
            <li key={slug}>
              {title}: {reason}
            </li>
          ))}
        </ul>
        {file !== null && (
          <p className="mt-1">
            File có dữ liệu của các trang còn lại, và danh sách này trong {INCOMPLETE_FILE}. Bấm “Tải bản sao lưu” để
            thử lại.
          </p>
        )}
      </div>
    </div>
  )
}

interface SavedFile {
  name: string
  url: string
  size: number
}

function DownloadBackup() {
  const noteId = useId()
  const link = useRef<HTMLAnchorElement>(null)
  const controller = useRef<AbortController>(null)
  const [progress, setProgress] = useState<BackupProgress | null>(null)
  const build = useMutation({
    mutationFn: async () => {
      controller.current = new AbortController()
      const { file, ...rest } = await buildBackup(setProgress, controller.current.signal)
      const saved: SavedFile | null = file && {
        name: backupFileName(new Date(), rest.missing.length === 0),
        url: URL.createObjectURL(file),
        size: file.size,
      }
      return { ...rest, file: saved }
    },
    onSettled: () => setProgress(null),
  })
  const file = build.data?.file

  // Leaving the screen stops the download.
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!file) return
    // The browser saves the file by itself; the link stays for one that blocks that.
    link.current?.click()
    return () => URL.revokeObjectURL(file.url)
  }, [file])

  return (
    <div className="mt-4 rounded-2xl border border-border bg-card p-4">
      <h3 className="font-semibold text-base">Tải về máy</h3>
      <p className="mt-1 text-muted-foreground text-sm">
        Một file ZIP gồm dữ liệu ứng dụng mới nhất của mỗi trang, cấu hình quyền truy cập và danh mục.
      </p>
      <p id={noteId} className="mt-2 flex gap-2 text-sm">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>
          File chứa dữ liệu ứng dụng của các trang và không được mã hoá: ai mở được file đều đọc được. Chỉ lưu ở nơi bạn
          tin tưởng, không gửi cho người khác.
        </span>
      </p>
      <Button
        className="mt-3 min-h-11 px-4"
        aria-describedby={noteId}
        disabled={build.isPending}
        onClick={() => build.mutate()}
      >
        <Download aria-hidden="true" />
        {build.isPending ? 'Đang tạo…' : 'Tải bản sao lưu'}
      </Button>
      {progress && (
        <div className="mt-3">
          <progress
            aria-label="Tiến độ tải dữ liệu"
            className="h-2 w-full accent-foreground"
            value={progress.bytesDone}
            max={Math.max(progress.bytesTotal, 1)}
          />
          <p className="text-muted-foreground text-sm">
            {progress.pagesDone}/{progress.pagesTotal} trang · {formatBytes(progress.bytesDone)} /{' '}
            {formatBytes(progress.bytesTotal)}
          </p>
        </div>
      )}
      <ErrorAlert
        message={build.isError ? errorText(build.error, 'Không tạo được bản sao lưu.') : null}
        className="mt-3 empty:mt-0"
      />
      <div role="alert" className="mt-3 empty:mt-0">
        {build.data && <MissingPages {...build.data} />}
      </div>
      <p role="status" className={file ? 'mt-3 text-sm' : 'sr-only'}>
        {build.isPending && 'Đang tạo bản sao lưu, hãy giữ màn hình này mở.'}
        {file &&
          `${build.data?.missing.length ? 'Đã tạo bản chưa đầy đủ' : 'Đã tạo'} ${file.name} (${formatBytes(file.size)}). Nếu trình duyệt chưa tự lưu, dùng nút bên dưới.`}
      </p>
      {file && (
        <a
          ref={link}
          href={file.url}
          download={file.name}
          className={buttonVariants({ variant: 'outline', className: 'mt-2 min-h-11 px-4' })}
        >
          Lưu file ZIP
        </a>
      )}
    </div>
  )
}
