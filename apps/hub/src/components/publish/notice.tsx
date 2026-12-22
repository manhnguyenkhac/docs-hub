import { Info, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

/** A message that is not an error: something the hub did or the owner should look at. The text keeps full contrast. */
export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warning'; children: ReactNode }) {
  const Icon = tone === 'warning' ? TriangleAlert : Info
  return (
    <div
      className={`flex min-w-0 gap-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere] ${
        tone === 'warning' ? 'border-amber-500/60 bg-amber-500/10' : 'border-border bg-muted/60'
      }`}
    >
      <Icon
        aria-hidden="true"
        className={`mt-0.5 size-4 shrink-0 ${
          tone === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'
        }`}
      />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
