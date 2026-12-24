import { type CatalogPage, STATUS_LABELS, TYPE_LABELS } from '@docs-hub/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { Archive, ArchiveRestore, Pencil, Upload } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { MetaEditor } from '@/components/publish/meta-editor'
import { Section } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { pagesQuery } from '@/lib/api'
import { fetchPageMeta, showMetaInCatalog, updatePageMeta } from '@/lib/api-publish'
import { formatDate, label } from '@/lib/catalog-labels'
import { loadDraft, metaDraftKey } from '@/lib/draft-store'
import { META_FIELD_LABELS } from '@/lib/meta-form'
import { errorCode, failureMessage } from '@/lib/publish-errors'
import { PROGRESS_TEXT } from '@/lib/versions/labels'
import { useDeployProgress } from '@/lib/versions/use-followed-versions'
import { SyncRow } from './sync-row'

/** page.json of the page: what it says, editing it, archiving the page and the way to publish a new version. */
export function MetaSection({ page }: { page: CatalogPage }) {
  return (
    <Section id="meta-heading" title="Thông tin mô tả">
      <MetaPanel key={page.slug} page={page} />
    </Section>
  )
}

function MetaPanel({ page }: { page: CatalogPage }) {
  // Text typed before a reload opens the editor again.
  const [editing, setEditing] = useState(() => loadDraft(metaDraftKey(page.slug)) !== null)
  /** The owner opened the editor to change the data sync. */
  const [atSync, setAtSync] = useState(false)
  const [saved, setSaved] = useState<{ text: string; commit?: string | undefined } | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const syncButton = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(editing)
  useEffect(() => {
    if (wasEditing.current && !editing) (atSync ? syncButton : editButton).current?.focus()
    wasEditing.current = editing
  }, [editing, atSync])
  const edit = (sync: boolean) => {
    setSaved(null)
    setAtSync(sync)
    setEditing(true)
  }

  return (
    <div className="min-w-0">
      {editing ? (
        <MetaEditor
          page={page}
          startAtSync={atSync}
          onSaved={(text, commit) => {
            setSaved({ text, commit })
            setEditing(false)
          }}
          onCancel={(note) => {
            if (note) setSaved({ text: note })
            setEditing(false)
          }}
        />
      ) : (
        <>
          <MetaList page={page}>
            <SyncRow ref={syncButton} slug={page.slug} onEdit={() => edit(true)} />
          </MetaList>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              to="/publish"
              search={{ slug: page.slug }}
              className={cn(buttonVariants({ variant: 'secondary' }), 'min-h-11 px-4')}
            >
              <Upload aria-hidden="true" />
              Đăng phiên bản mới
            </Link>
            <Button ref={editButton} variant="outline" className="min-h-11 px-4" onClick={() => edit(false)}>
              <Pencil aria-hidden="true" />
              Sửa thông tin
            </Button>
            <ArchiveButton page={page} onStart={() => setSaved(null)} onSaved={(text) => setSaved({ text })} />
          </div>
        </>
      )}
      <p role="status" className="mt-3 text-sm empty:sr-only">
        {saved?.text}
        {saved?.commit && <DeployText key={saved.commit} slug={page.slug} commit={saved.commit} />}
      </p>
    </div>
  )
}

/** How the version that was just made gets to the visitors. */
function DeployText({ slug, commit }: { slug: string; commit: string }) {
  return ` ${PROGRESS_TEXT[useDeployProgress(slug, commit)]}`
}

/** `children`: rows with more than a text. */
function MetaList({ page, children }: { page: CatalogPage; children: ReactNode }) {
  const rows: [string, string | null][] = [
    [META_FIELD_LABELS.type, label(TYPE_LABELS, page.type)],
    [META_FIELD_LABELS.status, label(STATUS_LABELS, page.status)],
    [META_FIELD_LABELS.project, page.project],
    [META_FIELD_LABELS.customer, page.customer],
    [META_FIELD_LABELS.summary, page.summary],
    [META_FIELD_LABELS.tags, page.tags.join(', ')],
    [META_FIELD_LABELS.appliesTo, page.appliesTo],
    [META_FIELD_LABELS.verifiedAt, page.verifiedAt && formatDate(page.verifiedAt)],
  ]
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {rows.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
            {value || <span className="text-muted-foreground">Chưa có</span>}
          </dd>
        </div>
      ))}
      {children}
    </dl>
  )
}

function archiveFailure(error: unknown): string {
  const code = errorCode(error)
  if (code === 'page_changed') {
    return 'Trang vừa có một phiên bản khác (ví dụ đẩy lên từ máy tính) nên chưa đổi trạng thái.'
  }
  // Trying again is safe: it reads the page first, and the hub makes no version when nothing changes.
  if (code === 'commit_unknown') {
    return 'Mất kết nối hoặc GitHub gặp lỗi đúng lúc lưu nên chưa rõ đã đổi trạng thái hay chưa. Nếu trạng thái ở trên vẫn như cũ, hãy bấm lại.'
  }
  return failureMessage(error)
}

/** One action both ways. It reads page.json right before writing, so it never undoes another change. */
function ArchiveButton({
  page,
  onStart,
  onSaved,
}: {
  page: CatalogPage
  onStart: () => void
  onSaved: (message: string) => void
}) {
  const queryClient = useQueryClient()
  const archived = page.status === 'archived'
  const change = useMutation({
    mutationFn: async (status: 'active' | 'archived') => {
      const { meta, tree } = await fetchPageMeta(page.slug)
      const next = { ...meta, status }
      await updatePageMeta(page.slug, next, tree)
      return next
    },
    onMutate: onStart,
    onSuccess: (meta) => {
      showMetaInCatalog(queryClient, page.slug, meta)
      onSaved(
        meta.status !== 'archived'
          ? 'Đã bỏ lưu trữ. Trang trở lại trạng thái Đang dùng.'
          : // Archiving does not change who may open the page; a page taken down stays down.
            page.visibility === 'gone'
            ? 'Đã lưu trữ. Trang vẫn đang gỡ, không ai mở được; danh mục ghi là Lưu trữ.'
            : 'Đã lưu trữ. Trang vẫn mở được như cũ, danh mục ghi là Lưu trữ.',
      )
    },
    onError: (error) => {
      // The catalog may know by now.
      if (errorCode(error) === 'commit_unknown') {
        void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
      }
    },
  })
  const start = () => change.mutate(archived ? 'active' : 'archived')
  const Icon = archived ? ArchiveRestore : Archive
  const name = archived ? 'Bỏ lưu trữ' : 'Lưu trữ trang'
  const code = change.isError ? errorCode(change.error) : null
  // The page changed between the read and the write.
  const changed = code === 'page_changed'
  /** The answer was not clear, but the catalog has the new status. */
  const settled = code === 'commit_unknown' && page.status === change.variables
  return (
    <>
      <Button variant="outline" className="min-h-11 px-4" disabled={change.isPending} onClick={start}>
        <Icon aria-hidden="true" />
        {name}
      </Button>
      <ErrorAlert
        message={change.isError && !settled ? archiveFailure(change.error) : null}
        className="basis-full empty:sr-only"
      />
      {changed && (
        <Button variant="outline" className="min-h-11 px-4" onClick={start}>
          Tải phiên bản mới nhất rồi {name.toLocaleLowerCase('vi')}
        </Button>
      )}
    </>
  )
}
