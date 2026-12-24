import { namesWithout } from '@docs-hub/shared'
import { useEffect, useRef } from 'react'
import type { CopiesQuestion as Question } from '@/lib/use-copies-question'
import { DeleteCopies } from './delete-copies'

/** The question of useCopiesQuestion at the end of a form; nothing when `show` is false. */
export function CopiesQuestion({
  question: { names, isAgreed, onAgree, asked },
  show,
  added,
  wasAsked,
  missing,
}: {
  question: Question
  show: boolean
  /** The names that the owner has just put on the list. */
  added: readonly string[]
  /** The last attempt ended in this question, so it wrote nothing. */
  wasAsked: boolean
  /** The owner tried to go on without agreeing. */
  missing: boolean
}) {
  const consent = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (asked) consent.current?.focus()
  }, [asked])
  const isOwn = namesWithout(names, added).length === 0
  return (
    <>
      <p aria-live="polite" className="sr-only">
        {show && !isAgreed && 'Hub cần bạn đồng ý xoá các bản dữ liệu đang giữ. Câu hỏi ở cuối form.'}
      </p>
      {show && (
        <DeleteCopies
          ref={consent}
          title={`${wasAsked ? 'Chưa ghi gì. ' : ''}${
            isOwn
              ? 'Bạn thêm những tên này vào danh sách chỉ nằm trên thiết bị, còn hub đang giữ các bản dữ liệu gửi lên từ trước:'
              : 'Hub chưa ghi nhận những dữ liệu này của trang là chỉ nằm trên thiết bị, không gửi lên hub:'
          }`}
          names={names}
          agreed={isAgreed}
          onChange={onAgree}
          missing={missing && !isAgreed}
        />
      )}
    </>
  )
}
