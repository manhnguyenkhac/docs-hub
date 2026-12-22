import { ChevronDown } from 'lucide-react'
import type { ReactNode, Ref } from 'react'

/** The row that opens and closes a native `<details>`, with an arrow that shows its state. */
export function DisclosureSummary({ children, ref }: { children: ReactNode; ref?: Ref<HTMLElement> }) {
  return (
    <summary
      ref={ref}
      className="flex min-h-11 cursor-pointer select-none list-none items-center justify-between gap-2 rounded-xl font-medium text-sm outline-none focus-visible:outline-2 focus-visible:outline-foreground [&::-webkit-details-marker]:hidden"
    >
      <span className="min-w-0">{children}</span>
      <ChevronDown aria-hidden="true" className="size-5 shrink-0 [details[open]>summary>&]:rotate-180" />
    </summary>
  )
}
