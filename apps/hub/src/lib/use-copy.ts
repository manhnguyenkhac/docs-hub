import { type Dispatch, useEffect, useState } from 'react'

export type CopyState = 'idle' | 'copied' | 'failed'

/** Sets the state of the one place whose text the clipboard holds, as far as the hub knows. */
let holder: Dispatch<CopyState> | null = null

/**
 * Copies text to the clipboard and remembers how the last try went. The clipboard holds one text: a place that says
 * "copied" stops saying so when another one is copied, or a password that shows only once would be put away unsaved.
 */
export function useCopy(): [state: CopyState, copy: (text: string) => Promise<void>] {
  const [state, setState] = useState<CopyState>('idle')
  useEffect(
    () => () => {
      if (holder === setState) holder = null
    },
    [],
  )
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      setState('failed')
      return
    }
    if (holder !== setState) holder?.('idle')
    holder = setState
    setState('copied')
  }
  return [state, copy]
}

/** Not every browser has the system share sheet. */
export const canShare = (): boolean => typeof navigator.share === 'function'

/** Opens the share sheet. It rejects when the owner closes it: nothing to report. */
export const shareUrl = (url: string): void => void navigator.share({ url }).catch(() => {})
