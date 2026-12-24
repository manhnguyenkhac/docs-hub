import { ClipboardPaste, FileCode, FolderOpen, Upload } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { TextAreaField } from './field'

export type SourceMode = 'files' | 'paste'

const MODES = [
  ['files', 'Chọn file', Upload],
  ['paste', 'Dán HTML', FileCode],
] as const

// Phones without folder picking (iOS before 18.4) do not have the property.
const CAN_PICK_FOLDER = 'webkitdirectory' in HTMLInputElement.prototype

/** Where the page comes from: files, a folder, a zip, or HTML copied from an AI chat. */
export function SourcePicker({
  mode,
  onMode,
  onPick,
  pasted,
  onPaste,
  disabled,
}: {
  mode: SourceMode
  onMode: (mode: SourceMode) => void
  onPick: (files: File[]) => void
  pasted: string
  onPaste: (text: string) => void
  disabled: boolean
}) {
  const name = useId()
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="sr-only">Nguồn nội dung</legend>
      <div className="grid grid-cols-2 gap-1 rounded-2xl bg-muted p-1">
        {MODES.map(([value, text, Icon]) => (
          <label
            key={value}
            className="relative flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl text-sm has-checked:bg-background has-checked:font-medium has-checked:shadow-xs has-focus-visible:outline-2 has-focus-visible:outline-foreground"
          >
            <input
              type="radio"
              name={name}
              value={value}
              checked={mode === value}
              onChange={() => onMode(value)}
              className="sr-only"
            />
            <Icon aria-hidden="true" className="size-4" />
            {text}
          </label>
        ))}
      </div>
      <div className="mt-3 min-w-0">
        {mode === 'files' ? <FilePanel onPick={onPick} /> : <PastePanel pasted={pasted} onPaste={onPaste} />}
      </div>
    </fieldset>
  )
}

function FilePanel({ onPick }: { onPick: (files: File[]) => void }) {
  return (
    <div className="rounded-2xl border border-border border-dashed p-4">
      <div className="flex flex-wrap gap-2">
        <FileButton multiple onPick={onPick} className={buttonVariants({ variant: 'outline' })}>
          <Upload aria-hidden="true" />
          Chọn file hoặc .zip
        </FileButton>
        {CAN_PICK_FOLDER && (
          <FileButton webkitdirectory="" onPick={onPick} className={buttonVariants({ variant: 'outline' })}>
            <FolderOpen aria-hidden="true" />
            Chọn thư mục
          </FileButton>
        )}
      </div>
      <p className="mt-3 text-muted-foreground text-sm">
        Một file HTML, nhiều file của cùng một trang, hoặc một file .zip. Mỗi file tối đa 25 MiB.
      </p>
    </div>
  )
}

/** A native file input that looks like a button: the label is the touch target, the input keeps the keyboard. */
export function FileButton({
  children,
  className,
  onPick,
  ...input
}: { children: ReactNode; onPick: (files: File[]) => void } & ComponentProps<'input'>) {
  return (
    <label
      className={cn(
        className,
        'relative min-h-11 cursor-pointer px-4 has-focus-visible:outline-2 has-focus-visible:outline-foreground',
      )}
    >
      <input
        {...input}
        type="file"
        className="sr-only"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          // The same file can be picked again after it was changed.
          event.target.value = ''
          if (files.length > 0) onPick(files)
        }}
      />
      {children}
    </label>
  )
}

function PastePanel({ pasted, onPaste }: { pasted: string; onPaste: (text: string) => void }) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [blocked, setBlocked] = useState(false)

  const pasteFromClipboard = async () => {
    const text = await navigator.clipboard?.readText().catch(() => '')
    setBlocked(!text)
    if (!text || !textarea.current) return
    textarea.current.value = text
    onPaste(text)
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Button variant="outline" className="min-h-11 self-start px-4" onClick={() => void pasteFromClipboard()}>
        <ClipboardPaste aria-hidden="true" />
        Dán từ bộ nhớ tạm
      </Button>
      <ErrorAlert
        message={blocked ? 'Không đọc được bộ nhớ tạm. Hãy chạm giữ vào ô bên dưới rồi chọn Dán.' : null}
        className="empty:sr-only"
      />
      {/* Not controlled: a pasted page can be megabytes long. */}
      <TextAreaField
        ref={textarea}
        label="Mã HTML"
        defaultValue={pasted}
        onChange={onPaste}
        rows={7}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        placeholder="<!doctype html>…"
        className="font-mono text-sm max-sm:text-base"
        hint="Mã được lưu thành một file HTML của trang."
      />
    </div>
  )
}
