import { notifyManager } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'

/** Whether the focus is nowhere the owner can see: on <body>, or on an element that is gone or hidden. */
export function focusLost(): boolean {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) return true
  // A browser without checkVisibility cannot tell: the focus then stays where it is.
  return !active.isConnected || active.checkVisibility?.() === false
}

/**
 * Moves the focus after the next render, for an action that removes or hides the focused control: a secret put away, a
 * row revoked, a card replaced, a disclosure closed. Without it the focus falls to <body> and a keyboard or screen
 * reader user starts again at the top. It never takes the focus from a place the owner has moved it to meanwhile.
 */
export function useFocusLater(): (target: () => HTMLElement | null) => void {
  const [request, setRequest] = useState<{ target: () => HTMLElement | null } | null>(null)
  useEffect(() => {
    if (request && focusLost()) request.target()?.focus()
  }, [request])
  // Queued behind the screen updates of TanStack Query, which come in a later task: the focus moves once the new state
  // (the card that replaces the old one, the dialog gone) is on screen.
  return useCallback((target: () => HTMLElement | null) => notifyManager.schedule(() => setRequest({ target })), [])
}
