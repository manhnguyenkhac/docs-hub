import {
  type CatalogPage,
  type CustomerChange,
  checkSiteFiles,
  namesWithout,
  type PageMetaResponse,
  type PublishFile,
  type SiteProblem,
  siteProblemMessage,
} from '@docs-hub/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useBlocker } from '@tanstack/react-router'
import { cn } from 'cn'
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Section } from '@/components/screen'
import { Button, buttonVariants } from '@/components/ui/button'
import { pagesQuery } from '@/lib/api'
import { fetchPageMeta, pageFilesQuery, showMetaInCatalog } from '@/lib/api-publish'
import { catalogChange, unclearChangeText } from '@/lib/customer-outcome'
import { clearDraft, loadDraft, publishDraftKey, saveDraft } from '@/lib/draft-store'
import { cleanPastedHtml, detectTitle, looksLikeHtml, TITLE_SEARCH_CHARS } from '@/lib/html-text'
import {
  customerNames,
  draftOf,
  EMPTY_DRAFT,
  type FieldErrors,
  META_FIELD_LABELS,
  type MetaDraft,
  type MetaField,
  parseDraft,
  rebaseDraft,
  sameDraft,
  slugProblem,
  suggestSlug,
} from '@/lib/meta-form'
import { errorCode, errorMessage } from '@/lib/publish-errors'
import { readErrorMessage, readPickedFiles } from '@/lib/read-files'
import { type ChosenFile, entryOptions, fitEntry, removedPaths, withoutFile } from '@/lib/site-files'
import { excludeOf, listedNames, namesAfter } from '@/lib/sync-exclusions'
import { useCopiesQuestion } from '@/lib/use-copies-question'
import { useCustomerAnswer } from '@/lib/use-customer-answer'
import { catalogValues, conflictText } from './catalog-values'
import { CopiesQuestion } from './copies-question'
import { Disclosure, TextField } from './field'
import { MetaFields } from './meta-fields'
import { Notice } from './notice'
import { ProgressPanel } from './publish-progress'
import type { Published } from './publish-result'
import { ContentWarnings, SiteProblems, SiteSummary, UnknownFiles } from './site-summary'
import { type SourceMode, SourcePicker } from './source-picker'
import { useContentScan } from './use-content-scan'
import { type PublishJob, type PublishState, usePublish } from './use-publish'

interface Content {
  files: ChosenFile[]
  skipped: string[]
  trimmed: boolean
}

const NO_ERRORS: FieldErrors = {}
const NO_FILES: ChosenFile[] = []

/**
 * Publishes a new page, or a new version of `page` when `initialBase` is given. Everything typed stays through errors,
 * retries and a reload; only the chosen files must be picked again after a reload.
 */
export function PublishForm({
  slug,
  initialBase,
  page,
  onDone,
}: {
  /** null for a new page. */
  slug: string | null
  initialBase: PageMetaResponse | null
  page: CatalogPage | null
  onDone: (published: Published) => void
}) {
  const queryClient = useQueryClient()
  const pages = useQuery(pagesQuery).data?.pages
  const key = publishDraftKey(slug)
  const isNew = slug === null

  const [base, setBase] = useState(initialBase)
  const saved = useMemo(() => (base ? draftOf(base.meta, base.missingExclusions) : EMPTY_DRAFT), [base])
  const [stored] = useState(() => loadDraft(key))
  /** The kept draft moved onto the version read now; fields that version changed as well are named to the owner. */
  const [rebased] = useState(() => stored && rebaseDraft(stored.draft, stored.saved, saved))
  // The entry belongs to the chosen files, which a reload forgets.
  const [draft, setDraft] = useState<MetaDraft>(() => (rebased ? { ...rebased.draft, entry: saved.entry } : saved))
  const [restored, setRestored] = useState(stored !== null)
  const restoredConflicts = rebased?.conflicts.filter((field) => field !== 'entry') ?? []
  const [typedSlug, setTypedSlug] = useState(stored?.slugEdited ? (stored.slug ?? '') : null)
  const [note, setNote] = useState(stored?.note ?? '')

  const [mode, setMode] = useState<SourceMode>('files')
  const [contents, setContents] = useState<Record<SourceMode, Content | null>>({ files: null, paste: null })
  const [pasted, setPasted] = useState('')
  const [readingFiles, setReadingFiles] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [dropNote, setDropNote] = useState<string | null>(null)
  const readController = useRef<AbortController | null>(null)
  /** The entry picked by hand and the wish to rename belong to the files they were made for. */
  const [pickedEntry, setPickedEntry] = useState<string | null>(null)
  const [renamed, setRenamed] = useState(false)
  /** A title taken from the HTML is replaced by the next file's; one the owner typed is not. */
  const foundTitle = useRef('')

  const [attempts, setAttempts] = useState(0)
  const [reloading, setReloading] = useState(false)
  const [reloadNote, setReloadNote] = useState<string | null>(null)
  /** What the owner agreed to when the files that go away could not be named; see `replacing`. */
  const [accepted, setAccepted] = useState<string | null>(null)

  const content = contents[mode]
  const reading = readingFiles && mode === 'files'
  const site = useMemo(
    () => fitEntry(content?.files ?? NO_FILES, saved.entry, renamed),
    [content, saved.entry, renamed],
  )
  const entry = pickedEntry ?? site.entry
  const slugText = slug ?? typedSlug ?? suggestSlug(draft.title)
  const slugIssue = isNew ? slugProblem(slugText, pages ?? []) : null
  const { findings, unsyncable, pending: scanning } = useContentScan(site.files)
  // The new version replaces all files: which ones go away must be known, or accepted unseen, before it is sent.
  const currentFiles = useQuery({ ...pageFilesQuery(slug ?? '', base?.commit ?? ''), enabled: base !== null })
  const listFailed = currentFiles.errorUpdateCount > 0
  const listing = base !== null && currentFiles.data === undefined && (currentFiles.isFetching || !listFailed)
  const filesUnknown = base !== null && !currentFiles.data && (currentFiles.data === null || listFailed)
  const removed = content && currentFiles.data ? removedPaths(currentFiles.data, site.files) : []
  /** The consent is for this version of the page and these files only. */
  const replacing = JSON.stringify([base?.commit, site.files.map((file) => file.path)])
  const consentMissing = content !== null && filesUnknown && accepted !== replacing

  /** The names on `syncExclude` now, and in the new version. */
  const listed = listedNames(base?.meta ?? null, base?.missingExclusions)
  const excluded = namesAfter(draft.syncExclude.names, draft.sync, listed)
  const syncExclude = excludeOf(excluded, base?.meta ?? null)
  const siteProblems: SiteProblem[] = content
    ? checkSiteFiles(
        site.files.map(({ path, blob }) => ({ path, size: blob.size })),
        { entry, spa: draft.spa, sync: draft.sync, syncExclude },
      )
    : [{ code: 'no_files' }]
  const workerProblem = siteProblems.find((problem) => problem.code === 'sync_service_worker')
  /** Why this page cannot sync, said at the switch as soon as it is turned on. */
  const syncError = workerProblem
    ? siteProblemMessage(workerProblem)
    : draft.sync && unsyncable
      ? `Không bật được đồng bộ dữ liệu vì "${unsyncable}" lưu dạng UTF-16 hoặc UTF-32. Hãy lưu lại file dạng UTF-8 rồi chọn lại.`
      : undefined
  const parsed = useMemo(
    () => parseDraft({ ...draft, entry }, base?.meta ?? null, base?.missingExclusions),
    [draft, entry, base],
  )
  const fieldErrors: FieldErrors = {
    ...(attempts > 0 ? parsed.errors : NO_ERRORS),
    ...(syncError && { sync: syncError }),
  }
  // An address that is taken or malformed shows at once; a missing one only after the owner tries to publish.
  const slugError = slugIssue && (attempts > 0 || slugText !== '') ? slugIssue : null
  const names = customerNames(draft, base?.meta ?? null)
  const { answer, setAnswer } = useCustomerAnswer(names)
  const unanswered = names !== null && answer === null
  const metaFields = new Set<MetaField>([
    ...(Object.keys(parsed.errors ?? {}) as MetaField[]),
    ...(unanswered ? (['customer'] as const) : []),
    ...(syncError ? (['sync'] as const) : []),
  ])
  const copies = useCopiesQuestion(base, { sync: draft.sync, names: excluded })
  // The copies of a page that goes to another customer are deleted in any case.
  const needsConsent = copies.names.length > 0 && answer !== 'transfer'
  const lacksConsent = needsConsent && !copies.isAgreed
  const blockers = [
    ...(siteProblems.length > 0 ? ['File của trang'] : []),
    ...(consentMissing ? ['Xác nhận bỏ file cũ'] : []),
    ...(slugIssue ? ['Địa chỉ'] : []),
    ...[...metaFields].map((field) => META_FIELD_LABELS[field]),
    ...(lacksConsent ? ['Xác nhận xoá các bản dữ liệu'] : []),
  ]

  const { state, start, cancel, reset } = usePublish((job: PublishJob, commit, accessReset) => {
    clearDraft(key)
    showMetaInCatalog(queryClient, job.slug, job.meta, catalogChange(job.customerChange ?? null, accessReset))
    onDone({ slug: job.slug, title: job.meta.title, commit, accessReset })
  }, copies.onAsked)
  const running = state.status === 'running'
  /** As in the editor of the metadata: the question about the copies, not a failure. */
  const wasAsked = state.status === 'failed' && state.code === 'copies_deletion_required' && copies.asked !== null
  /** Something about the chosen files is not known yet. */
  const checking = reading || scanning || (content !== null && listing)

  // Unsent text survives an accidental reload (never the files or the pasted HTML).
  useEffect(() => {
    if (state.status === 'done') return
    if (sameDraft(draft, saved) && typedSlug === null && note === '') clearDraft(key)
    else saveDraft(key, { draft, saved, slug: typedSlug ?? undefined, slugEdited: typedSlug !== null, note })
  }, [state.status, draft, saved, typedSlug, note, key])

  useEffect(() => () => readController.current?.abort(), [])

  const askBeforeLeaving = useCallback(
    () => !window.confirm('Trang chưa đăng xong. Rời màn hình này sẽ dừng việc đăng. Vẫn rời?'),
    [],
  )
  useBlocker({ shouldBlockFn: askBeforeLeaving, enableBeforeUnload: true, disabled: !running })

  // Keep the focus where the owner has to look next.
  const form = useRef<HTMLFormElement>(null)
  const problemBox = useRef<HTMLDivElement>(null)
  const progressBox = useRef<HTMLDivElement>(null)
  const resultBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (attempts === 0) return
    if (problemBox.current?.hasChildNodes()) problemBox.current.focus()
    else form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [attempts])
  /** The question about the copies takes the focus itself. */
  const failedOtherwise = state.status === 'failed' && state.code !== 'copies_deletion_required'
  useEffect(() => {
    if (state.status === 'running') progressBox.current?.focus()
    if (failedOtherwise) resultBox.current?.focus()
  }, [state.status, failedOtherwise])

  const patch = (changes: Partial<MetaDraft>) => {
    const { entry: nextEntry, ...fields } = changes
    if (nextEntry !== undefined) setPickedEntry(nextEntry)
    setDraft((current) => ({ ...current, ...fields }))
  }

  const changeContent = (source: SourceMode, next: Content | null) => {
    setContents((current) => ({ ...current, [source]: next }))
    setPickedEntry(null)
    setRenamed(false)
    setReadError(null)
    setDropNote(null)
    if (state.status === 'failed') reset()
  }

  /** Leaves out one of the chosen files. Everything that depends on the files is checked again. */
  const dropFile = (index: number) => {
    const path = site.files[index]?.path
    const files = content && withoutFile(content.files, index)
    setContents((current) => ({ ...current, [mode]: files && { ...content, files } }))
    if (path === entry) {
      setPickedEntry(null)
      setRenamed(false)
    }
    setDropNote(files ? `Đã bỏ "${path}", còn ${files.length} file.` : `Đã bỏ "${path}". Hãy chọn file khác.`)
    if (state.status === 'failed') reset()
    if (!files) form.current?.querySelector<HTMLElement>('input[type="file"]')?.focus()
  }

  const offerTitle = (title: string) => {
    if (!isNew || title === '') return
    const previous = foundTitle.current
    foundTitle.current = title
    setDraft((current) => (current.title === '' || current.title === previous ? { ...current, title } : current))
  }

  const pick = async (picked: File[]) => {
    readController.current?.abort()
    const controller = new AbortController()
    readController.current = controller
    const { signal } = controller
    changeContent('files', null)
    setReadingFiles(true)
    try {
      const { files, skipped } = await readPickedFiles(picked, signal)
      const fitted = fitEntry(files, saved.entry)
      const main = fitted.files.find((file) => file.path === fitted.entry)
      const title = main ? detectTitle(await main.blob.slice(0, TITLE_SEARCH_CHARS).text()) : ''
      if (signal.aborted) return
      changeContent('files', { files, skipped, trimmed: false })
      offerTitle(title)
    } catch (error) {
      if (signal.aborted) return
      setReadError(readErrorMessage(error))
    }
    setReadingFiles(false)
  }

  const paste = (text: string) => {
    setPasted(text)
    const { html, trimmed } = cleanPastedHtml(text)
    if (html.trim() === '') return changeContent('paste', null)
    changeContent('paste', { files: [{ path: saved.entry, blob: new Blob([html]) }], skipped: [], trimmed })
    offerTitle(detectTitle(html))
  }

  const changeMode = (next: SourceMode) => {
    setMode(next)
    setPickedEntry(null)
    setRenamed(false)
    setReadError(null)
    setDropNote(null)
    if (state.status === 'failed') reset()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (running || checking) return
    if (blockers.length > 0 || !parsed.meta) {
      setAttempts((count) => count + 1)
      return
    }
    setReloadNote(null)
    const files: PublishFile[] = site.files.map(({ path, blob }) => ({
      path,
      size: blob.size,
      read: async () => new Uint8Array(await blob.arrayBuffer()),
    }))
    void start({
      slug: slugText,
      meta: parsed.meta,
      files,
      base,
      note: note.trim(),
      // With the names it answers for: the hub asks again when it finds others.
      ...(answer && { customerChange: answer, ...(names && { customer: names }) }),
      ...(needsConsent && { deleteCopiesFor: copies.names }),
    })
  }

  useEffect(() => {
    // The catalog then names the page that has the address.
    if (state.status === 'failed' && state.code === 'slug_taken') {
      void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
    }
  }, [state, queryClient])

  /** Another version appeared: start from it, keeping the chosen files and what was typed. */
  const reloadBase = async () => {
    if (!slug) return
    setReloading(true)
    try {
      const latest = await fetchPageMeta(slug)
      const rebased = rebaseDraft(draft, saved, draftOf(latest.meta, latest.missingExclusions))
      setBase(latest)
      setDraft(rebased.draft)
      setReloadNote(
        `Đã tải phiên bản mới nhất; file đã chọn và nội dung đang gõ vẫn giữ nguyên. Đăng tiếp sẽ thay các file của phiên bản đó.${conflictText(rebased.conflicts)}`,
      )
      reset()
    } catch (error) {
      setReloadNote(errorMessage(errorCode(error)))
    }
    setReloading(false)
  }

  const startOver = () => {
    clearDraft(key)
    setDraft(saved)
    setTypedSlug(null)
    setNote('')
    setRestored(false)
  }

  const { projects, customers } = useMemo(() => catalogValues(pages ?? []), [pages])
  const entries = useMemo(() => entryOptions(site.files.map((file) => file.path)), [site.files])
  const fields = (
    <MetaFields
      draft={{ ...draft, entry }}
      onChange={patch}
      errors={fieldErrors}
      saved={base?.meta ?? null}
      gone={page?.visibility === 'gone'}
      customer={{ names, answer, onAnswer: setAnswer, missing: attempts > 0 && unanswered }}
      projects={projects}
      customers={customers}
      entries={entries}
      paths={site.files.map((file) => file.path)}
      lost={base?.missingExclusions}
      address={
        isNew && (
          <TextField
            label="Địa chỉ"
            value={slugText}
            onChange={setTypedSlug}
            error={slugError && <SlugError message={slugError.message} takenSlug={slugError.taken?.slug ?? null} />}
            announce
            required
            autoCapitalize="none"
            spellCheck={false}
            hint="Tên ngắn trong địa chỉ của trang, không đổi được về sau."
          />
        )
      }
    />
  )
  // Also opened for a question about the customer, as when a kept draft names another one.
  const metaError = Object.keys(fieldErrors).length > 0 || names !== null

  return (
    <form ref={form} noValidate onSubmit={submit} className="min-w-0">
      {restored && (
        <div className="mt-4">
          <Notice>
            Đã giữ lại thông tin bạn đang điền. File hoặc HTML đã chọn thì cần chọn lại.
            {restoredConflicts.length > 0 &&
              ` Từ lần điền trước, trang đã có phiên bản mới hơn.${conflictText(restoredConflicts)}`}
            <Button variant="outline" className="mt-2 flex min-h-11 px-4" onClick={startOver}>
              Xoá và điền lại
            </Button>
          </Notice>
        </div>
      )}

      <Section id="content-heading" title="Nội dung">
        <div className="flex min-w-0 flex-col gap-3">
          <SourcePicker
            mode={mode}
            onMode={changeMode}
            onPick={(files) => void pick(files)}
            pasted={pasted}
            onPaste={paste}
            disabled={running}
          />
          <p role="status" className="text-muted-foreground text-sm empty:sr-only">
            {reading ? 'Đang đọc file…' : content && listing ? 'Đang xem trang hiện có những file nào…' : dropNote}
          </p>
          <ErrorAlert message={mode === 'files' ? readError : null} className="empty:sr-only" />
          {content && (
            <SiteSummary
              site={site}
              entry={entry}
              skipped={content.skipped}
              trimmed={content.trimmed}
              removed={removed}
              problems={siteProblems}
              onDrop={mode === 'files' ? dropFile : null}
              disabled={running}
              onRename={site.change?.kind === 'entry' && !running ? () => setRenamed(true) : null}
            />
          )}
          {content && filesUnknown && (
            <UnknownFiles
              truncated={currentFiles.data === null}
              loading={currentFiles.isFetching}
              onRetry={() => void currentFiles.refetch()}
              accepted={accepted === replacing}
              onAccept={(agreed) => setAccepted(agreed ? replacing : null)}
              disabled={running}
              missing={attempts > 0 && consentMissing}
            />
          )}
          {mode === 'paste' && content && !looksLikeHtml(pasted) && (
            <Notice tone="warning">Nội dung dán vào không giống mã HTML. Hãy kiểm tra trước khi đăng.</Notice>
          )}
          <ContentWarnings findings={findings} visibility={page?.visibility ?? null} />
          <SiteProblems ref={problemBox} problems={content || attempts > 0 ? siteProblems : []} />
        </div>
      </Section>

      <Section id="meta-heading" title="Thông tin mô tả">
        <fieldset disabled={running} className="min-w-0">
          <legend className="sr-only">Thông tin mô tả</legend>
          {isNew ? (
            fields
          ) : (
            <div className="flex min-w-0 flex-col gap-4">
              <TextField
                label="Ghi chú cho phiên bản này (không bắt buộc)"
                value={note}
                onChange={setNote}
                maxLength={200}
                hint="Hiện trong danh sách phiên bản, ví dụ: sửa bước 3."
              />
              {/* An update rarely touches the metadata. */}
              <Disclosure
                title="Sửa tiêu đề, dự án và thông tin khác"
                // A kept draft must not turn data sync on or off unseen.
                unfolded={draft.sync !== saved.sync}
                hasError={metaError}
              >
                {fields}
              </Disclosure>
            </div>
          )}
          <div className={needsConsent ? 'mt-4' : undefined}>
            <CopiesQuestion
              question={copies}
              show={needsConsent}
              added={namesWithout(excluded, listed)}
              wasAsked={wasAsked}
              missing={attempts > 0}
            />
          </div>
        </fieldset>
      </Section>

      <div className="mt-8 flex min-w-0 flex-col gap-3">
        {running ? (
          <ProgressPanel ref={progressBox} progress={state.progress} onCancel={cancel} />
        ) : (
          <>
            <div ref={resultBox} tabIndex={-1} className="outline-none empty:sr-only">
              {state.status === 'failed' && !wasAsked && (
                <Failure
                  failure={state}
                  chosen={answer}
                  gone={page?.visibility === 'gone'}
                  reloading={reloading}
                  onReload={() => void reloadBase()}
                />
              )}
            </div>
            <p role="status" className="rounded-lg text-sm empty:sr-only">
              {reloadNote}
            </p>
            <ErrorAlert
              message={attempts > 0 && blockers.length > 0 ? `Cần sửa trước khi đăng: ${blockers.join(', ')}.` : null}
              className="empty:sr-only"
            />
            <Button type="submit" className="min-h-12 w-full text-base" disabled={checking || reloading}>
              {state.status === 'failed'
                ? 'Thử lại'
                : removed.length > 0
                  ? `Đăng và bỏ ${removed.length} file`
                  : isNew
                    ? 'Đăng trang'
                    : 'Đăng phiên bản mới'}
            </Button>
          </>
        )}
      </div>
    </form>
  )
}

function SlugError({ message, takenSlug }: { message: string; takenSlug: string | null }) {
  return (
    <>
      {message}
      {takenSlug && (
        <>
          {' '}
          Chọn địa chỉ khác, hoặc
          <Link
            to="/publish"
            search={{ slug: takenSlug }}
            className="flex min-h-11 w-fit items-center rounded underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-foreground"
          >
            đăng phiên bản mới cho trang đó
          </Link>
        </>
      )}
    </>
  )
}

const ACTION = cn(buttonVariants({ variant: 'outline' }), 'min-h-11 self-start px-4')

/** What went wrong and the one thing that helps, besides trying again. */
function Failure({
  failure: { code, message, slug, maybeDone, sentChange },
  chosen,
  gone,
  reloading,
  onReload,
}: {
  failure: Extract<PublishState, { status: 'failed' }>
  /** The answer about the customer on the screen now, which may not be the one the earlier attempt sent. */
  chosen: CustomerChange | null
  gone: boolean
  reloading: boolean
  onReload: () => void
}) {
  if (code === 'aborted') return <Notice>{message}</Notice>
  const earlier = sentChange && unclearChangeText(sentChange, chosen, gone, false)
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ErrorAlert
        message={
          maybeDone
            ? `Lần đăng trước nhiều khả năng đã xong. Hãy mở trang để kiểm tra trước khi đăng lại.${earlier ? ` ${earlier}` : ''}`
            : message
        }
      />
      {code === 'page_changed' && (
        <Button variant="outline" className="min-h-11 self-start px-4" disabled={reloading} onClick={onReload}>
          Tải phiên bản mới nhất
        </Button>
      )}
      {/* In another tab: the chosen files would be lost here. */}
      {maybeDone && (
        <a href={`/pages/${slug}`} target="_blank" rel="noreferrer" className={ACTION}>
          Xem trang (tab mới)
        </a>
      )}
      {code === 'commit_unknown' && (
        <a href="/" target="_blank" rel="noreferrer" className={ACTION}>
          Xem danh mục (tab mới)
        </a>
      )}
      {code === 'unauthorized' && (
        <a href="/login" target="_blank" rel="noreferrer" className={ACTION}>
          Đăng nhập lại (tab mới)
        </a>
      )}
    </div>
  )
}
