import { type Ref, useId } from 'react'
import { CHOICE_CLASS } from '@/components/form-styles'
import { EXCLUSION_KINDS, splitName, unseenIn } from '@/lib/sync-exclusions'
import { FieldError } from './field'

/** A name with its kind of storage. Spaces around it and hidden characters belong to the name, and nobody would see them. */
export function ExclusionName({ name }: { name: string }) {
  const { kind, text } = splitName(name)
  const unseen = unseenIn(text)
  return (
    <>
      <bdi className="whitespace-pre-wrap font-mono">{text}</bdi> ({EXCLUSION_KINDS[kind]}
      {unseen && `, ${unseen}`})
    </>
  )
}

/** Names on `syncExclude` of a page, as the hub's answers write them: `localStorage:pin`. */
export function ExclusionNames({ names }: { names: readonly string[] }) {
  return (
    <ul className="my-2 list-disc pl-5 [overflow-wrap:anywhere]">
      {names.map((name) => (
        <li key={name}>
          <ExclusionName name={name} />
        </li>
      ))}
    </ul>
  )
}

/**
 * Asks before a version with names on `syncExclude` that the hub has no note of: the copies of the page's data that the
 * hub keeps still hold what the names stand for, so it deletes them all.
 */
export function DeleteCopies({
  title,
  names,
  agreed,
  onChange,
  missing,
  disabled = false,
  ref,
}: {
  /** Where the names come from; the list of them follows. */
  title: string
  names: readonly string[]
  agreed: boolean
  onChange: (agreed: boolean) => void
  /** The owner tried to go on without agreeing. */
  missing: boolean
  disabled?: boolean
  ref?: Ref<HTMLInputElement>
}) {
  const id = useId()
  return (
    <div className="min-w-0 text-sm">
      <div id={`${id}-names`}>
        <p className="font-medium">{title}</p>
        <ExclusionNames names={names} />
      </div>
      <label className={CHOICE_CLASS}>
        <input
          ref={ref}
          type="checkbox"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-names ${id}-text${missing ? ` ${id}-error` : ''}`}
          aria-invalid={missing || undefined}
          checked={agreed}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
        />
        <span className="min-w-0">
          <span id={`${id}-label`} className="block font-medium">
            Xoá mọi bản dữ liệu của trang mà hub đang giữ
          </span>
          <span id={`${id}-text`} className="block text-muted-foreground">
            Các bản đó có thể còn chứa phần dữ liệu trên, và xoá rồi thì không hoàn tác được. Bản đã sao lưu trong repo
            docs-hub-backup không bị xoá. Dữ liệu trên thiết bị vẫn còn. Nếu trang đang bật đồng bộ, thiết bị gửi lại
            phần được phép ở lần mở trang tiếp theo. Phần chỉ nằm trên thiết bị không có bản sao lưu: mất máy là mất.
          </span>
        </span>
      </label>
      {/* The checkbox may have the focus before its description has the error. */}
      <FieldError id={`${id}-error`} announce>
        {missing && 'Đánh dấu ô này thì mới tiếp tục được.'}
      </FieldError>
    </div>
  )
}
