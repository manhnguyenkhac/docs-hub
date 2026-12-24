import type { CopyState } from '@/lib/use-copy'

/** Says how copying the text above it went. */
export function CopyStatus({ state }: { state: CopyState }) {
  return (
    <p role="status" className="mt-1 min-h-5 text-muted-foreground text-sm">
      {state === 'copied' && 'Đã sao chép.'}
      {state === 'failed' && 'Không sao chép được. Nhấn giữ vào nội dung ở trên để chọn và sao chép.'}
    </p>
  )
}
