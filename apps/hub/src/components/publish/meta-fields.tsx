import {
  type CustomerChange,
  type CustomerNames,
  PAGE_STATUSES,
  PAGE_TYPES,
  type PageMeta,
  STATUS_LABELS,
  TYPE_LABELS,
} from '@docs-hub/shared'
import type { ReactNode } from 'react'
import { label } from '@/lib/catalog-labels'
import { type FieldErrors, META_FIELD_LABELS, type MetaDraft, type MetaField } from '@/lib/meta-form'
import { CustomerChoice } from './customer-choice'
import { CheckField, Disclosure, SelectField, TextAreaField, TextField } from './field'
import { SyncFields } from './sync-fields'

const OPTIONAL_FIELDS: MetaField[] = ['customer', 'summary', 'tags', 'appliesTo', 'verifiedAt']
const ADVANCED_FIELDS: MetaField[] = ['entry', 'spa']

const TYPE_OPTIONS = PAGE_TYPES.map((type) => [type, label(TYPE_LABELS, type)] as const)
const STATUS_OPTIONS = PAGE_STATUSES.map((status) => [status, label(STATUS_LABELS, status)] as const)

/** The question asked when the draft names another customer than the saved page.json. */
export interface CustomerQuestion {
  /** null while the customer stays the same, and for a new page. */
  names: CustomerNames | null
  answer: CustomerChange | null
  onAnswer: (change: CustomerChange) => void
  /** The owner tried to save without an answer. */
  missing: boolean
}

/** The fields of page.json, required ones first; used to publish a page and to edit its metadata. */
export function MetaFields({
  draft,
  onChange,
  errors,
  saved,
  gone,
  customer,
  projects,
  customers,
  entries,
  paths,
  lost = [],
  address,
  unfolded = false,
  startAtSync = false,
}: {
  draft: MetaDraft
  onChange: (changes: Partial<MetaDraft>) => void
  errors: FieldErrors
  /** page.json of an existing page; null for a new one. */
  saved: PageMeta | null
  /** The page was taken down: nobody can open it, so another customer changes nothing about its access. */
  gone: boolean
  customer: CustomerQuestion
  projects: readonly string[]
  customers: readonly string[]
  /** HTML files to pick the entry from; null when the files are not known. */
  entries: readonly string[] | null
  /** Every file of the page; null when they are not known. */
  paths: readonly string[] | null
  /** Names that page.json has lost from its `syncExclude` (PageMetaResponse.missingExclusions). */
  lost?: readonly string[] | undefined
  /** The address field of a new page, shown under the title. */
  address?: ReactNode
  unfolded?: boolean
  /** The owner came to change the data sync. */
  startAtSync?: boolean
}) {
  const text = (field: 'title' | 'project' | 'customer' | 'summary' | 'tags' | 'appliesTo' | 'verifiedAt') => ({
    label: META_FIELD_LABELS[field],
    value: draft[field],
    error: errors[field],
    onChange: (value: string) => onChange({ [field]: value }),
  })

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TextField {...text('title')} required enterKeyHint="next" />
      {address}
      {/* Side by side, or one below the other when larger text leaves no room for their values. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-3">
        <SelectField
          label={META_FIELD_LABELS.type}
          value={draft.type}
          error={errors.type}
          required
          options={draft.type === '' ? [['', 'Chọn loại…'], ...TYPE_OPTIONS] : TYPE_OPTIONS}
          onChange={(value) => onChange({ type: value as MetaDraft['type'] })}
        />
        <SelectField
          label={META_FIELD_LABELS.status}
          value={draft.status}
          options={STATUS_OPTIONS}
          onChange={(value) => onChange({ status: value as MetaDraft['status'] })}
        />
      </div>
      <TextField
        {...text('project')}
        required
        suggestions={projects}
        hint="Dự án hoặc nhóm trang, dùng để lọc trong danh mục."
      />

      <Disclosure
        title="Thông tin thêm: khách hàng, mô tả, thẻ, ngày xác minh"
        unfolded={unfolded}
        // A question about the customer opens it too, also for a draft kept from an earlier visit.
        hasError={OPTIONAL_FIELDS.some((field) => errors[field]) || customer.names !== null}
      >
        <div className="flex min-w-0 flex-col gap-4">
          <TextField {...text('customer')} suggestions={customers} />
          <p aria-live="polite" className="sr-only">
            {customer.names && 'Khách hàng đã khác. Hãy chọn ý nghĩa của thay đổi ở ngay bên dưới.'}
          </p>
          {customer.names && (
            <CustomerChoice
              names={customer.names}
              value={customer.answer}
              onChange={customer.onAnswer}
              gone={gone}
              missing={customer.missing}
            />
          )}
          <TextAreaField {...text('summary')} rows={3} />
          <TextField {...text('tags')} autoCapitalize="none" hint="Cách nhau bằng dấu phẩy, ví dụ: máy chủ, cài đặt." />
          <TextField {...text('appliesTo')} hint="Hệ thống hoặc phiên bản mà tài liệu nói tới." />
          <TextField
            {...text('verifiedAt')}
            type="date"
            hint="Ngày gần nhất đối chiếu nội dung với hệ thống thật. Quá 90 ngày, danh mục sẽ nhắc kiểm lại."
          />
        </div>
      </Disclosure>

      <Disclosure
        title="Nâng cao: file mở đầu tiên, kiểu ứng dụng"
        hasError={ADVANCED_FIELDS.some((field) => errors[field])}
      >
        <div className="flex min-w-0 flex-col gap-3">
          {entries ? (
            <SelectField
              label={META_FIELD_LABELS.entry}
              value={draft.entry}
              error={errors.entry}
              options={[...new Set([...entries, draft.entry])].map((entry) => [entry, entry])}
              onChange={(entry) => onChange({ entry })}
            />
          ) : (
            <TextField
              label={META_FIELD_LABELS.entry}
              value={draft.entry}
              error={errors.entry}
              autoCapitalize="none"
              spellCheck={false}
              onChange={(entry) => onChange({ entry })}
            />
          )}
          <CheckField
            label="Ứng dụng một trang (SPA)"
            hint="Đường dẫn lạ mở lại index.html. Chỉ bật cho ứng dụng tự xử lý đường dẫn, ví dụ bản build Angular hoặc React."
            checked={draft.spa}
            error={errors.spa}
            onChange={(spa) => onChange({ spa })}
          />
        </div>
      </Disclosure>

      <SyncFields
        draft={draft}
        onChange={onChange}
        errors={errors}
        saved={saved}
        lost={lost}
        paths={paths}
        startHere={startAtSync}
      />
    </div>
  )
}
