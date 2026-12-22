// Classes of the native form controls, the same look as the search box and filters of the catalog.

const FOCUS = 'outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'

/** text-base: iOS zooms into inputs with a smaller font. */
export const INPUT_CLASS = `h-11 w-full min-w-0 rounded-xl border border-border bg-input/30 px-3 text-base placeholder:text-muted-foreground ${FOCUS}`
export const SELECT_CLASS = `h-11 w-full min-w-0 rounded-xl border border-border bg-input/30 px-2 text-base ${FOCUS}`
/** A block that takes the focus when the control in it went away (a secret put away, a revoked row). */
export const FOCUS_RING = 'rounded-2xl outline-none focus-visible:outline-2 focus-visible:outline-foreground'
/** A radio button or checkbox with its label and explanation; the whole row is the target. */
export const CHOICE_CLASS =
  'flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-checked:border-foreground has-focus-visible:outline-2 has-focus-visible:outline-foreground has-focus-visible:outline-offset-2'
