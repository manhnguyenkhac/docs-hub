import { namesWithout, type PageMeta } from '@docs-hub/shared'
import { Plus, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { FieldErrors, MetaDraft } from '@/lib/meta-form'
import { serviceWorkerIn } from '@/lib/site-files'
import {
  EXCLUSION_KINDS,
  type ExclusionKind,
  listedNames,
  nameDoubt,
  nameProblem,
  namesAfter,
  splitName,
} from '@/lib/sync-exclusions'
import { ExclusionName } from './delete-copies'
import { CheckField, Disclosure, FieldError, SelectField, TextField } from './field'
import { Notice } from './notice'

const KIND_OPTIONS = [
  ['localStorage', 'Khoá localStorage'],
  ['indexedDB', 'Cơ sở dữ liệu IndexedDB'],
] as const

type Exclusions = MetaDraft['syncExclude']

interface SyncFieldsProps {
  draft: Pick<MetaDraft, 'sync' | 'syncExclude'>
  onChange: (changes: Partial<MetaDraft>) => void
  errors: FieldErrors
  /** page.json of an existing page; null for a new one. */
  saved: PageMeta | null
  /** Names in force that page.json has lost: the next version has them again. */
  lost: readonly string[]
  /** The files of the page; null when they are not known. */
  paths: readonly string[] | null
  /** The owner came to change this: it is open and has the focus. */
  startHere: boolean
}

/** Data sync of a page, and the names of the data that never leaves the device (D-74). */
export function SyncFields({ draft, onChange, errors, saved, lost, paths, startHere }: SyncFieldsProps) {
  const { sync, syncExclude } = draft
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (startHere) box.current?.querySelector('input')?.focus()
  }, [startHere])
  const worker = serviceWorkerIn(paths ?? [])
  const listed = listedNames(saved, lost)
  const names = namesAfter(syncExclude.names, sync, listed)
  const wasSync = saved?.sync ?? false
  // Also while the owner turns sync off: a new name is how the hub deletes the copies that hold what must not be there.
  const canAdd = sync || wasSync
  const changeList = (changes: Partial<Exclusions>) => {
    // A list that is only there for its names goes away with the last one, and the focus with it.
    if (!canAdd && listed.length === 0 && changes.names?.length === 0) box.current?.querySelector('input')?.focus()
    onChange({ syncExclude: { ...syncExclude, ...changes } })
  }
  return (
    <Disclosure
      title={`Đồng bộ dữ liệu giữa các thiết bị: ${sync ? 'đang bật' : 'đang tắt'}`}
      // A kept draft must not turn it on or off unseen.
      unfolded={startHere || sync !== wasSync}
      hasError={Boolean(errors.sync || errors.syncExclude)}
    >
      <div ref={box} className="flex min-w-0 flex-col gap-3">
        <CheckField
          name="sync"
          label="Đồng bộ dữ liệu trình duyệt"
          hint="Dành cho trang có lưu dữ liệu bạn nhập: hub sao lưu phần đó và đưa tới mọi thiết bị của bạn."
          checked={sync}
          error={errors.sync}
          announce
          onChange={(next) =>
            // No saved name can be off the list of a page that syncs: one that was taken off is on it again.
            onChange({
              sync: next,
              ...(next && { syncExclude: { ...syncExclude, names: namesAfter(syncExclude.names, true, listed) } }),
            })
          }
        />
        <div aria-live="polite" className="flex min-w-0 flex-col gap-3 empty:sr-only">
          {sync && (
            <Notice>
              <p>
                Dữ liệu trang lưu trong trình duyệt (localStorage, IndexedDB) được chép lên hub và sao lưu vào repo
                docs-hub-backup mà chỉ bạn xem được, <strong className="font-semibold">không mã hoá</strong>. Trang có
                mã PIN, mật khẩu hay khoá riêng thì thêm tên của chúng vào danh sách bên dưới trước khi lưu. Phần đăng
                nhập của Firebase, Supabase, Auth0 và vài dịch vụ tương tự đã được bỏ qua sẵn.
              </p>
              {!saved && (
                <p className="mt-2">
                  Nếu địa chỉ này từng là của một trang đã xoá thì danh sách của trang đó không còn hiệu lực: hãy thêm
                  lại các tên.
                </p>
              )}
              <p className="mt-2">
                {wasSync
                  ? 'Trang đã bật đồng bộ từ trước. Nếu đổi danh sách, đồng bộ tạm dừng cho tới khi phiên bản này lên mạng và bạn mở lại trang.'
                  : 'Đồng bộ chỉ bắt đầu khi phiên bản này đã lên mạng và bạn mở lại trang.'}
              </p>
            </Notice>
          )}
          {sync && worker && (
            <Notice tone="warning">
              Trang có file giống service worker ("{worker}"). Nếu đúng vậy, trình duyệt có thể vẫn mở bản cũ của trang
              và chưa đồng bộ. Khi phiên bản này đã lên mạng, hãy đóng hết các tab của trang rồi mở lại. Nếu sau đó mục
              “Dữ liệu đã lưu” vẫn chưa có bản nào thì trang chưa đồng bộ: cần đăng một phiên bản có file service worker
              đã đổi nội dung.
            </Notice>
          )}
          {!sync && wasSync && (
            <Notice tone="warning">
              <p>
                Sau khi lưu, hub ngừng đồng bộ dữ liệu của trang này. Dữ liệu trên thiết bị và các bản hub đang giữ
                không bị xoá, và bản mới nhất vẫn có thể được sao lưu vào repo docs-hub-backup trong vài giờ tới. Bạn
                bật lại được về sau.
              </p>
              <p className="mt-2">
                Lỡ gửi lên mã PIN hay khoá riêng thì thêm tên của nó vào danh sách bên dưới: khi lưu, hub xoá mọi bản
                đang giữ. Bản đã nằm trong docs-hub-backup thì không bị xoá.
              </p>
            </Notice>
          )}
        </div>
        {(canAdd || listed.length + names.length > 0) && (
          <ExclusionList
            value={syncExclude}
            names={names}
            sync={sync}
            canAdd={canAdd}
            fixed={sync ? listed : []}
            lost={lost}
            error={errors.syncExclude}
            onChange={changeList}
          />
        )}
      </div>
    </Disclosure>
  )
}

function ExclusionList({
  value: { names: draftNames, typed, kind },
  names,
  sync,
  canAdd,
  fixed,
  lost,
  error,
  onChange,
}: {
  value: Exclusions
  /** The list after saving. */
  names: readonly string[]
  sync: boolean
  /** False: the list is only there to take names off it. */
  canAdd: boolean
  /** Names that this version cannot take off the list. */
  fixed: readonly string[]
  /** Names that page.json lacks now. */
  lost: readonly string[]
  error: string | undefined
  onChange: (changes: Partial<Exclusions>) => void
}) {
  const id = useId()
  const group = useRef<HTMLFieldSetElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  /** Why the last try to add the typed name did not work; with `plain`, the owner chooses between that and the text. */
  const [problem, setProblem] = useState<{ text: string; plain?: string } | null>(null)
  const [said, setSaid] = useState('')
  /** The place of the name that was just taken off: the button that had the focus is gone. */
  const removed = useRef<number | null>(null)
  useEffect(() => {
    if (removed.current === null) return
    const buttons = group.current?.querySelectorAll<HTMLElement>('li button') ?? []
    const next = buttons[Math.min(removed.current, buttons.length - 1)] ?? group.current
    removed.current = null
    next?.focus()
  })

  const add = (text: string, isAnswered = false) => {
    const doubt = isAnswered || text.trim() === '' ? null : nameDoubt(text)
    if (doubt) {
      setProblem({
        text: `Tên đang gõ có ${doubt.found}. Bàn phím điện thoại và việc sao chép hay tự thêm vào, mà sai một ký tự là dữ liệu đó vẫn bị gửi đi.`,
        plain: doubt.plain,
      })
      return
    }
    const reason = nameProblem(text, kind, names)
    if (reason) {
      setProblem({ text: reason })
      group.current?.querySelector('input')?.focus()
      return
    }
    setProblem(null)
    setSaid(`Đã thêm "${text}" vào danh sách.`)
    onChange({ names: [...draftNames, `${kind}:${text.normalize()}`], typed: '' })
    // The buttons that answer the question are gone.
    if (isAnswered) addButton.current?.focus()
  }
  const remove = (name: string, place: number) => {
    removed.current = place
    setSaid(`Đã bỏ "${splitName(name).text}" khỏi danh sách.`)
    onChange({ names: draftNames.filter((other) => other !== name) })
  }
  const removable = namesWithout(names, fixed)

  return (
    <fieldset
      ref={group}
      tabIndex={-1}
      aria-describedby={`${id}-about${canAdd ? '' : ` ${id}-error`}`}
      className="min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-4"
    >
      <legend className="font-medium text-sm">Dữ liệu chỉ nằm trên thiết bị</legend>
      <p id={`${id}-about`} className="mt-1 text-muted-foreground text-sm">
        {sync
          ? 'Những tên trong danh sách này không bao giờ gửi lên hub và không có bản sao lưu nào: mất máy là mất.'
          : 'Đang tắt đồng bộ nên bỏ được tên khỏi danh sách. Tên đã bỏ thì từ lần bật sau, dữ liệu đó được gửi lên hub.'}
      </p>
      {names.length > 0 ? (
        <ul
          aria-label="Danh sách dữ liệu chỉ nằm trên thiết bị"
          className="mt-2 divide-y divide-border rounded-xl border border-border text-sm"
        >
          {names.map((name) => (
            <li key={name} className="flex min-h-11 min-w-0 items-center gap-2 py-0.5 pr-1 pl-3">
              <span className="min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere]">
                <ExclusionName name={name} />
                {lost.includes(name) && (
                  <span className="block text-muted-foreground">Đang thiếu trong page.json, được ghi lại khi lưu.</span>
                )}
              </span>
              {removable.includes(name) && (
                <Button
                  variant="ghost"
                  className="min-h-11 shrink-0 px-3"
                  aria-label={`Bỏ ${splitName(name).text} (${EXCLUSION_KINDS[splitName(name).kind]})`}
                  onClick={() => remove(name, removable.indexOf(name))}
                >
                  <X aria-hidden="true" />
                  Bỏ
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 rounded-xl border border-border border-dashed p-3 text-sm">
          {sync ? 'Chưa có tên nào. Trang không giữ gì bí mật thì để trống.' : 'Danh sách đang trống.'}
        </p>
      )}
      {fixed.length > 0 && (
        <p className="mt-2 text-muted-foreground text-sm">
          Tên đã lưu không bỏ được khi đang bật đồng bộ. Muốn bỏ: tắt đồng bộ, bỏ tên rồi lưu, sau đó bật lại.
        </p>
      )}
      {!canAdd && (
        <FieldError id={`${id}-error`} announce>
          {error}
        </FieldError>
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
      {canAdd && (
        <div className="mt-4 flex min-w-0 flex-col gap-3">
          <SelectField
            label="Loại dữ liệu"
            value={kind}
            options={KIND_OPTIONS}
            onChange={(next) => {
              setProblem(null)
              onChange({ kind: next as ExclusionKind })
            }}
          />
          <TextField
            label={kind === 'indexedDB' ? 'Tên cơ sở dữ liệu' : 'Tên khoá'}
            value={typed}
            error={problem?.text ?? error}
            announce
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            hint={
              <>
                Đúng từng ký tự như trong mã của trang, kể cả chữ hoa. Dấu * thay cho mọi chuỗi, ví dụ{' '}
                <span className="font-mono">nhap:*</span>. Không biết tên thì hỏi AI đã viết trang: "Mã PIN và khoá
                riêng nằm ở khoá localStorage hay cơ sở dữ liệu IndexedDB nào?" Chỉ loại trừ được cả khoá hoặc cả cơ sở
                dữ liệu, không loại được một mục bên trong.
              </>
            }
            onChange={(text) => {
              setProblem(null)
              onChange({ typed: text })
            }}
            onKeyDown={(event) => {
              // Enter adds the name instead of saving the form, but not while an input method composes a word.
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              add(typed)
            }}
          />
          {problem?.plain !== undefined && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" className="min-h-11 px-4" onClick={() => add(problem.plain ?? '', true)}>
                Bỏ phần thừa rồi thêm
              </Button>
              <Button variant="ghost" className="min-h-11 px-4" onClick={() => add(typed, true)}>
                Giữ nguyên rồi thêm
              </Button>
            </div>
          )}
          <Button ref={addButton} variant="outline" className="min-h-11 self-start px-4" onClick={() => add(typed)}>
            <Plus aria-hidden="true" />
            Thêm tên
          </Button>
        </div>
      )}
    </fieldset>
  )
}
