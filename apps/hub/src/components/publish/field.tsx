import { cn } from 'cn'
import { ChevronDown, CircleAlert } from 'lucide-react'
import { type ComponentProps, type ReactNode, type Ref, useId, useState } from 'react'

// Labelled form controls at touch size. Text is 16 px or more, so phones do not zoom in on focus.

const CONTROL =
  'block w-full min-w-0 rounded-xl border border-border bg-input/30 px-3 text-base placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2 disabled:opacity-60 aria-invalid:border-destructive'

interface FieldProps {
  label: string
  hint?: ReactNode
  error?: ReactNode
  /** For an error that appears while typing: read out as soon as it shows. */
  announce?: boolean
}

function Shell({ id, label, hint, error, announce, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block font-medium text-sm">
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-muted-foreground text-sm [overflow-wrap:anywhere]">
          {hint}
        </p>
      )}
      <FieldError id={`${id}-error`} announce={announce}>
        {error}
      </FieldError>
    </div>
  )
}

export function FieldError({
  id,
  announce,
  children,
}: {
  id: string
  announce?: boolean | undefined
  children: ReactNode
}) {
  return (
    <div id={id} aria-live={announce ? 'polite' : undefined}>
      {children && (
        <p className="mt-1 flex gap-1.5 text-sm [overflow-wrap:anywhere]">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>{children}</span>
        </p>
      )}
    </div>
  )
}

/** What a control says about itself: its error first, then its hint. */
const described = (id: string, { hint, error }: FieldProps) => ({
  'aria-invalid': error ? true : undefined,
  'aria-describedby': [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ') || undefined,
})

type ControlProps<Tag extends 'input' | 'select' | 'textarea'> = FieldProps &
  Omit<ComponentProps<Tag>, 'onChange' | 'id' | 'ref'> & { onChange: (value: string) => void }

export function TextField({
  label,
  hint,
  error,
  announce,
  onChange,
  suggestions,
  className,
  ...input
}: ControlProps<'input'> & { suggestions?: readonly string[] }) {
  const id = useId()
  return (
    <Shell id={id} label={label} hint={hint} error={error} announce={announce}>
      <input
        {...input}
        {...described(id, { label, hint, error })}
        id={id}
        list={suggestions?.length ? `${id}-list` : undefined}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        className={cn(CONTROL, 'h-12', className)}
      />
      {suggestions && suggestions.length > 0 && (
        <datalist id={`${id}-list`}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      )}
    </Shell>
  )
}

export function TextAreaField({
  label,
  hint,
  error,
  announce,
  onChange,
  className,
  ref,
  ...textarea
}: ControlProps<'textarea'> & { ref?: Ref<HTMLTextAreaElement> }) {
  const id = useId()
  return (
    <Shell id={id} label={label} hint={hint} error={error} announce={announce}>
      <textarea
        {...textarea}
        {...described(id, { label, hint, error })}
        ref={ref}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        className={cn(CONTROL, 'py-2.5', className)}
      />
    </Shell>
  )
}

export function SelectField({
  label,
  hint,
  error,
  announce,
  onChange,
  options,
  className,
  ...select
}: ControlProps<'select'> & { options: readonly (readonly [value: string, label: string])[] }) {
  const id = useId()
  return (
    <Shell id={id} label={label} hint={hint} error={error} announce={announce}>
      <select
        {...select}
        {...described(id, { label, hint, error })}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        className={cn(CONTROL, 'h-12 truncate', className)}
      >
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </Shell>
  )
}

export function CheckField({
  name,
  label,
  hint,
  error,
  announce,
  checked,
  disabled,
  onChange,
}: FieldProps & { name?: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const id = useId()
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="flex min-h-11 items-center gap-3 font-medium text-sm has-disabled:opacity-60">
        <input
          {...described(id, { label, hint, error })}
          id={id}
          name={name}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          className="size-5 shrink-0 accent-foreground focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2"
        />
        {label}
      </label>
      {hint && (
        <p id={`${id}-hint`} className="text-muted-foreground text-sm">
          {hint}
        </p>
      )}
      <FieldError id={`${id}-error`} announce={announce}>
        {error}
      </FieldError>
    </div>
  )
}

/** A part of the form that stays folded until the owner, or an error inside it, opens it. */
export function Disclosure({
  title,
  unfolded = false,
  hasError,
  children,
}: {
  title: string
  unfolded?: boolean
  hasError: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(unfolded || hasError)
  const [hadError, setHadError] = useState(hasError)
  // Adjusted while rendering, not in an effect: the form moves the focus to the field right after this render.
  if (hasError !== hadError) {
    setHadError(hasError)
    if (hasError) setOpen(true)
  }
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group min-w-0 rounded-2xl border border-border"
    >
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-4 py-2 font-medium text-sm focus-visible:outline-2 focus-visible:outline-foreground [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{title}</span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="min-w-0 px-4 pt-1 pb-4">{children}</div>
    </details>
  )
}
