import {
  type CatalogPage,
  type CustomerChange,
  excludedNames,
  namesWithout,
  type PageMeta,
  type PageMetaResponse,
} from '@docs-hub/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'
import { ApiError, pagesQuery } from '@/lib/api'
import { whenOnline } from '@/lib/api-access'
import { fetchPageMeta, pageFilesQuery, pageMetaQuery, showMetaInCatalog, updatePageMeta } from '@/lib/api-publish'
import { accessResetText, catalogChange, unclearChangeText, withGivenAway } from '@/lib/customer-outcome'
import { clearDraft, loadDraft, metaDraftKey, saveDraft } from '@/lib/draft-store'
import {
  customerNames,
  draftOf,
  type FieldErrors,
  META_FIELD_LABELS,
  type MetaField,
  parseDraft,
  rebaseDraft,
  sameDraft,
} from '@/lib/meta-form'
import { errorCode, errorMessage, failureMessage } from '@/lib/publish-errors'
import { siteErrorsOf } from '@/lib/site-errors'
import { entryOptions } from '@/lib/site-files'
import { excludeOf, listedNames, namesAfter } from '@/lib/sync-exclusions'
import { useCopiesQuestion } from '@/lib/use-copies-question'
import { useCustomerAnswer } from '@/lib/use-customer-answer'
import { catalogValues, conflictText } from './catalog-values'
import { CopiesQuestion } from './copies-question'
import { MetaFields } from './meta-fields'

interface EditorProps {
  page: CatalogPage
  /** `commit` is the version that has to be deployed now, when it is known and visitors get it. */
  onSaved: (message: string, commit?: string) => void
  /** Closes without saving; `note` when the owner should know what became of the text. */
  onCancel: (note?: string) => void
  /** Opens at the data sync instead of the first field. */
  startAtSync?: boolean
}

/** Edits page.json in place: reads it from the content repo first, because the catalog can be a few seconds behind. */
export function MetaEditor(props: EditorProps) {
  const meta = useQuery(pageMetaQuery(props.page.slug))
  if (meta.data) return <MetaForm {...props} initialBase={meta.data} />
  if (meta.isError) {
    return (
      <div>
        <ErrorAlert message={errorMessage(errorCode(meta.error))} />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="min-h-11 px-4"
            disabled={meta.isFetching}
            onClick={() => void meta.refetch()}
          >
            Thử lại
          </Button>
          <Button variant="ghost" className="min-h-11 px-4" onClick={() => props.onCancel()}>
            Đóng
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div aria-busy="true" className="h-40 animate-pulse rounded-2xl bg-muted motion-reduce:animate-none">
      <span className="sr-only">Đang tải thông tin mô tả…</span>
    </div>
  )
}

function saveFailure(error: unknown, maybeSaved: boolean): string {
  const code = errorCode(error)
  if (code === 'commit_unknown') {
    return 'Mất kết nối hoặc GitHub gặp lỗi đúng lúc lưu nên chưa rõ đã lưu hay chưa. Hãy tải bản mới nhất để kiểm tra.'
  }
  // "Changed" by the owner's own earlier attempt.
  if (code === 'page_changed' && maybeSaved) {
    return 'Lần lưu trước nhiều khả năng đã xong. Hãy tải bản mới nhất để kiểm tra.'
  }
  // Nothing left this time, but the earlier attempt is as unclear as it was.
  if (code === 'not_sent' && maybeSaved) {
    return 'Không có kết nối mạng, chưa gửi gì. Lần lưu trước vẫn chưa rõ đã lưu hay chưa: khi có mạng, hãy tải bản mới nhất để kiểm tra.'
  }
  return failureMessage(error)
}

const sameList = (a: PageMeta, b: PageMeta) =>
  excludedNames(a.syncExclude).join('\n') === excludedNames(b.syncExclude).join('\n')

function MetaForm({
  page,
  onSaved,
  onCancel,
  startAtSync = false,
  initialBase,
}: EditorProps & { initialBase: PageMetaResponse }) {
  const { slug } = page
  const gone = page.visibility === 'gone'
  const queryClient = useQueryClient()
  const pages = useQuery(pagesQuery).data?.pages
  const key = metaDraftKey(slug)
  const [base, setBase] = useState(initialBase)
  const saved = useMemo(() => draftOf(base.meta, base.missingExclusions), [base])
  /** Typed on an earlier visit, moved onto the version read now. */
  const [restored] = useState(() => {
    const stored = loadDraft(key)
    return stored && rebaseDraft(stored.draft, stored.saved, saved)
  })
  const [draft, setDraft] = useState(restored?.draft ?? saved)
  const [attempts, setAttempts] = useState(0)
  // A newer version may have changed a field the owner typed in too: say so, as after "load the latest version".
  const [reloadNote, setReloadNote] = useState(() =>
    restored && restored.conflicts.length > 0
      ? `Đã giữ lại phần bạn gõ lần trước, nhưng trang đã có phiên bản mới hơn.${conflictText(restored.conflicts)} Kiểm tra lại rồi lưu.`
      : null,
  )
  const files = useQuery(pageFilesQuery(slug, base.commit)).data ?? null

  useEffect(() => {
    if (sameDraft(draft, saved)) clearDraft(key)
    else saveDraft(key, { draft, saved })
  }, [draft, saved, key])

  const parsed = useMemo(() => parseDraft(draft, base.meta, base.missingExclusions), [draft, base])
  /** Nothing to commit. When page.json has lost names of its `syncExclude`, saving puts them back (the hub does). */
  const unchanged = sameDraft(draft, saved) && !base.missingExclusions
  /** The names on `syncExclude` now, and after saving. */
  const listed = useMemo(() => listedNames(base.meta, base.missingExclusions), [base])
  const excluded = useMemo(() => namesAfter(draft.syncExclude.names, draft.sync, listed), [draft, listed])
  const siteErrors = useMemo((): FieldErrors => {
    const { entry, spa, sync } = draft
    return files
      ? siteErrorsOf(files, { entry, spa, sync, syncExclude: excludeOf(excluded, base.meta) }, base.meta)
      : {}
  }, [draft, excluded, files, base])
  const errors: FieldErrors = { ...siteErrors, ...parsed.errors }
  const invalid = Object.keys(errors) as MetaField[]
  const names = customerNames(draft, base.meta)
  const { answer, setAnswer } = useCustomerAnswer(names)
  const unanswered = names !== null && answer === null
  const blockers = new Set<MetaField>([...invalid, ...(unanswered ? (['customer'] as const) : [])])

  const copies = useCopiesQuestion(base, { sync: draft.sync, names: excluded })
  // The copies of a page that goes to another customer are deleted in any case.
  const needsConsent = copies.names.length > 0 && !unchanged && answer !== 'transfer'
  const [missingConsent, setMissingConsent] = useState(false)

  /**
   * The version whose change got no clear answer, with the answer about the customer sent for it: it may have been
   * saved. `mixed` when attempts on it sent different answers: which one went through is not known.
   */
  const [unclear, setUnclear] = useState<{ tree: string; answer: CustomerChange | null; mixed: boolean } | null>(null)
  const maybeSaved = unclear?.tree === base.tree

  /** `note` says what happened to the access; a page that was taken down stays down whatever it says. */
  const finish = (meta: PageMeta, change: CustomerChange | null, note: string | null, commit?: string) => {
    clearDraft(key)
    showMetaInCatalog(queryClient, slug, meta, change)
    if (gone) return onSaved(`Đã lưu. Trang vẫn ở trạng thái Đã gỡ.${note ? ` ${note}` : ''}`)
    // A list that is short of names stops the sync until the version that has them is online.
    const waits = meta.sync && !(base.meta.sync && sameList(meta, base.meta))
    const said = [note, waits && 'Dữ liệu của trang được đồng bộ từ lần mở trang đầu tiên sau khi bản này lên mạng.']
      .filter(Boolean)
      .map((text) => ` ${text}`)
      .join('')
    // Without the commit the section cannot follow the deploy.
    onSaved(`Đã lưu.${said}${commit ? '' : ' Trang cập nhật sau ít phút.'}`, commit)
  }
  const save = useMutation({
    // The answer is the one sent, kept with the attempt: the owner may pick another one before the attempt ends.
    mutationFn: async (sent: CustomerChange | null) => {
      if (!parsed.meta) throw new Error('Invalid metadata')
      const meta = parsed.meta
      // Without a network nothing is sent, so the screen can say so instead of "not known".
      const { commit, accessReset } = await whenOnline(() =>
        updatePageMeta(slug, meta, base.tree, sent, sent && names, needsConsent ? copies.names : null),
      )
      return { meta: parsed.meta, change: sent, commit, accessReset }
    },
    onSuccess: ({ meta, change, commit, accessReset }) =>
      finish(meta, catalogChange(change, accessReset), accessReset ? accessResetText(accessReset, gone) : null, commit),
    onError: (error, sent) => {
      if (error instanceof ApiError && error.code === 'copies_deletion_required') copies.onAsked(error.exclusions)
      if (errorCode(error) !== 'commit_unknown') return
      const tree = base.tree
      setUnclear((first) =>
        first?.tree === tree
          ? { tree, answer: first.answer ?? sent, mixed: first.mixed || first.answer !== sent }
          : { tree, answer: sent, mixed: false },
      )
    },
  })
  const code = save.isError ? errorCode(save.error) : null
  /** The last attempt ended in the question about the copies, so it wrote nothing; the owner may have dealt with it since. */
  const wasAsked = code === 'copies_deletion_required' && copies.asked !== null
  const outdated = code === 'page_changed' || code === 'commit_unknown' || (code === 'not_sent' && maybeSaved)

  const reload = useMutation({
    mutationFn: () => fetchPageMeta(slug),
    onSuccess: (latest) => {
      // As it is written to page.json, without the spaces around it.
      const wanted = parseDraft(draft, latest.meta, latest.missingExclusions).meta
      if (unclear?.tree === base.tree && wanted && sameDraft(draftOf(wanted), draftOf(latest.meta))) {
        // Saved by an unclear attempt, with the answer sent then: the hub's own answer about the access is lost.
        const sent = unclear.answer
        return finish(latest.meta, sent, sent && unclearChangeText(sent, answer, gone, !unclear.mixed))
      }
      const rebased = rebaseDraft(draft, saved, draftOf(latest.meta, latest.missingExclusions))
      setBase(latest)
      setDraft(rebased.draft)
      setReloadNote(
        `Đã tải bản mới nhất và giữ phần bạn đang gõ. Kiểm tra lại rồi lưu.${conflictText(rebased.conflicts)}`,
      )
      save.reset()
    },
  })

  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [attempts])
  // The editor replaced the button that opened it.
  useEffect(() => {
    if (!startAtSync) form.current?.querySelector<HTMLElement>('input')?.focus()
  }, [startAtSync])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (save.isPending) return
    if (unchanged) return onCancel()
    const lacksConsent = needsConsent && !copies.isAgreed
    setMissingConsent(lacksConsent)
    if (blockers.size > 0 || lacksConsent) {
      setAttempts((count) => count + 1)
      return
    }
    setReloadNote(null)
    reload.reset()
    save.mutate(answer)
  }

  const { projects, customers } = useMemo(() => catalogValues(pages ?? []), [pages])
  return (
    <form ref={form} noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <fieldset disabled={save.isPending} className="min-w-0">
        <legend className="sr-only">Sửa thông tin mô tả</legend>
        <MetaFields
          draft={draft}
          onChange={(changes) => setDraft((current) => ({ ...current, ...changes }))}
          errors={attempts > 0 ? errors : siteErrors}
          saved={base.meta}
          gone={gone}
          customer={{ names, answer, onAnswer: setAnswer, missing: attempts > 0 && unanswered }}
          projects={projects}
          customers={customers}
          entries={files && entryOptions(files.map((file) => file.path))}
          paths={files?.map((file) => file.path) ?? null}
          lost={base.missingExclusions}
          unfolded
          startAtSync={startAtSync}
        />
        <div className={needsConsent ? 'mt-4' : undefined}>
          <CopiesQuestion
            question={copies}
            show={needsConsent}
            added={namesWithout(excluded, listed)}
            wasAsked={wasAsked}
            missing={missingConsent}
          />
        </div>
      </fieldset>
      <p role="status" className="text-sm empty:sr-only">
        {reloadNote}
      </p>
      <ErrorAlert
        message={
          reload.isError
            ? errorMessage(errorCode(reload.error))
            : save.isError && !wasAsked
              ? withGivenAway(saveFailure(save.error, maybeSaved), save.error)
              : attempts > 0 && blockers.size > 0
                ? `Cần sửa trước khi lưu: ${[...blockers].map((field) => META_FIELD_LABELS[field]).join(', ')}.`
                : null
        }
        className="empty:sr-only"
      />
      {outdated && (
        <Button
          variant="outline"
          className="min-h-11 self-start px-4"
          disabled={reload.isPending}
          onClick={() => reload.mutate()}
        >
          Tải bản mới nhất, giữ phần đang gõ
        </Button>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11 px-5" disabled={save.isPending}>
          {save.isPending ? 'Đang lưu…' : 'Lưu thông tin'}
        </Button>
        {needsConsent && !maybeSaved && (
          <Button
            variant="outline"
            className="min-h-11 px-4"
            disabled={save.isPending}
            onClick={() =>
              onCancel(
                'Chưa lưu và chưa xoá gì. Phần bạn đã sửa được giữ lại trong tab này: bấm “Sửa thông tin” để làm tiếp.',
              )
            }
          >
            Chưa xoá, để sau
          </Button>
        )}
        <Button
          variant="ghost"
          className="min-h-11 px-4"
          disabled={save.isPending}
          onClick={() => {
            clearDraft(key)
            onCancel()
          }}
        >
          Bỏ thay đổi
        </Button>
      </div>
    </form>
  )
}
