// When the owner last did something in this page. Only a write right after that is a change by the owner: an app that
// saves by itself must never beat, or push out of the history, what somebody really changed (docs/ARCHITECTURE.md §4.6).

/** What can lead to a change: scrolling ends in pointercancel, moving the pointer and the wheel change nothing. */
const INPUT_EVENTS = ['pointerdown', 'pointerup', 'pointercancel', 'click', 'keydown', 'input', 'drop', 'paste']
const DIALOGS = ['alert', 'confirm', 'prompt'] as const
/** A dialog that the browser does not show (while leaving, sandboxed, "no more dialogs") returns at once. */
const SHOWN_MS = 200
/** Keys pressed on the way out of the page, or not doing anything alone. */
const IDLE_KEY = /^(Alt|AltGraph|CapsLock|Control|Meta|Shift|F5)$/

/**
 * Own listeners instead of navigator.userActivation, which stays true after the first tap and is missing in Safari
 * before 16.4 and Firefox before 120. Returns the milliseconds since the last input; Infinity: none since the page
 * loaded. `isOurs`: what sync.js itself shows, whose buttons say nothing about the app's data.
 */
export function watchInput(win: Window, isOurs: (target: EventTarget | null) => boolean): () => number {
  // Two clocks: one can be set back, the other can stand still while the device sleeps.
  const now = () => [Date.now(), win.performance.now()] as const
  let last: readonly [number, number] | undefined
  let beforeTouch = last
  const onInput = (event: Event) => {
    if (!event.isTrusted || isOurs(event.target)) return
    const { type, isPrimary, key = '', ctrlKey, metaKey } = event as Partial<PointerEvent & KeyboardEvent> & Event
    if (type === 'pointercancel') {
      // The touch became a scroll.
      if (isPrimary) last = beforeTouch
      return
    }
    if (IDLE_KEY.test(key) || ((ctrlKey || metaKey) && key.toLowerCase() === 'r')) return
    if (type === 'pointerdown' && isPrimary) beforeTouch = last
    last = now()
  }
  // Registered before any script of the app, on the window and capturing: nothing can stop an event before it arrives.
  for (const type of INPUT_EVENTS) win.addEventListener(type, onInput, true)
  // Answering a dialog of the browser sends no event to the page, and can take long: "Delete everything?" - OK.
  for (const name of DIALOGS) {
    const dialog = win[name] as (...args: unknown[]) => unknown
    win[name] = ((...args: unknown[]) => {
      const opened = win.performance.now()
      try {
        return dialog.apply(win, args)
      } finally {
        if (win.performance.now() - opened >= SHOWN_MS) last = now()
      }
    }) as never
  }
  return () => {
    if (!last) return Number.POSITIVE_INFINITY
    const [wall, steady] = now()
    return Math.max(wall - last[0], steady - last[1])
  }
}
