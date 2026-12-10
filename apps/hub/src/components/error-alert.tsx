import { CircleAlert } from 'lucide-react'

/**
 * An error message in a live region that stays in the DOM, so screen readers announce a message that appears later.
 * The text uses the foreground colour (AA contrast in light and dark); red marks only the border and the icon.
 */
export function ErrorAlert({ message, className }: { message: string | null; className?: string }) {
  return (
    <div role="alert" className={className}>
      {message && (
        <p className="flex gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-foreground text-sm">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>{message}</span>
        </p>
      )}
    </div>
  )
}
