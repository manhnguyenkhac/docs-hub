import { CUSTOMER_CHANGE_LABELS, CUSTOMER_CHANGES, type CustomerChange, type CustomerNames } from '@docs-hub/shared'
import { type Ref, useId } from 'react'
import { CHOICE_CLASS } from '@/components/form-styles'
import { FieldError } from './field'

function question({ from, to }: CustomerNames): string {
  if (from === null) return `Trang được thêm khách hàng “${to}”. Thay đổi này là:`
  if (to === null) return `Trang không còn ghi khách hàng “${from}”. Thay đổi này là:`
  return `Khách hàng đổi từ “${from}” sang “${to}”. Thay đổi này là:`
}

function effect(change: CustomerChange, gone: boolean): string {
  if (change === 'rename') {
    const access = gone ? 'trạng thái Đã gỡ' : 'quyền truy cập'
    return `Trang vẫn của khách cũ: ${access}, mật khẩu, link chia sẻ và dữ liệu ứng dụng đã lưu giữ nguyên.`
  }
  const access = gone ? 'Trang vẫn ở trạng thái Đã gỡ' : 'Trang trở về Riêng tư'
  return `${access}, mật khẩu và link chia sẻ cũ ngừng hoạt động, dữ liệu ứng dụng đã lưu bị xoá khỏi hub và không hoàn tác được.`
}

/**
 * Asks what another customer name means: only the owner knows whether it corrects the old one or gives the page to
 * somebody else. Nothing is chosen beforehand, because one of the answers deletes data.
 */
export function CustomerChoice({
  names,
  value,
  onChange,
  gone,
  missing,
  disabled = false,
  ref,
}: {
  names: CustomerNames
  value: CustomerChange | null
  onChange: (change: CustomerChange) => void
  /** The page was taken down, and stays so whatever is chosen. */
  gone: boolean
  /** The owner tried to go on without an answer. */
  missing: boolean
  disabled?: boolean
  ref?: Ref<HTMLDivElement>
}) {
  const id = useId()
  return (
    <div
      ref={ref}
      role="radiogroup"
      tabIndex={-1}
      aria-labelledby={id}
      aria-required
      aria-invalid={missing || undefined}
      aria-describedby={missing ? `${id}-error` : undefined}
      className="min-w-0 rounded-xl outline-none focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-4"
    >
      <p id={id} className="mb-2 font-medium text-sm [overflow-wrap:anywhere]">
        {question(names)}
      </p>
      <div className="flex min-w-0 flex-col gap-2">
        {CUSTOMER_CHANGES.map((change) => (
          <label key={change} className={CHOICE_CLASS}>
            <input
              type="radio"
              name={id}
              value={change}
              aria-labelledby={`${id}-${change}`}
              aria-describedby={`${id}-${change}-text`}
              checked={value === change}
              disabled={disabled}
              onChange={() => onChange(change)}
              className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
            />
            <span className="min-w-0">
              <span id={`${id}-${change}`} className="block font-medium text-sm">
                {CUSTOMER_CHANGE_LABELS[change]}
              </span>
              <span id={`${id}-${change}-text`} className="block text-muted-foreground text-sm">
                {effect(change, gone)}
              </span>
            </span>
          </label>
        ))}
      </div>
      <FieldError id={`${id}-error`}>{missing && 'Chọn một trong hai để tiếp tục.'}</FieldError>
    </div>
  )
}
