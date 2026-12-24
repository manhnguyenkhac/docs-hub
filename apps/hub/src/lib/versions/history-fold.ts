import type { PageVersion } from '@docs-hub/shared'
import { type RefObject, useEffect, useRef, useState } from 'react'
import { focusLost } from '../use-focus-later'
import { newestCount } from './history'

interface Fold {
  /** The owner asked for the older versions. */
  open: boolean
  /** Commit of the last version that was on the screen. */
  last?: string | undefined
}

/** By page, until the hub is loaded again: the way back from "So sánh" leads to the same list. */
const folds = new Map<string, Fold>()

/**
 * How much of a long history is on the screen: it would push what follows, such as publishing a new version, out of
 * reach. A version that was shown stays, also when newer ones arrive above it. `keep` names others that have to show.
 */
export function useHistoryFold(slug: string, versions: PageVersion[], keep: unknown[]) {
  const [open, setOpen] = useState(() => folds.get(slug)?.open ?? false)
  const shown = open ? versions.length : newestCount(versions, [...keep, folds.get(slug)?.last])
  const last = versions[shown - 1]?.commit
  useEffect(() => {
    if (last !== undefined) folds.set(slug, { open, last })
  }, [slug, open, last])
  return { shown, folded: shown < versions.length, unfold: () => setOpen(true) }
}

/**
 * Moves the focus on to the first row that a "more" button adds to `list`, at once or when it has loaded, unless the
 * owner has moved it elsewhere meanwhile. Call the result when the button is pressed.
 */
export function useFocusAdded(
  list: RefObject<HTMLElement | null>,
  button: RefObject<HTMLElement | null>,
  versions: PageVersion[],
  shown: number,
): () => void {
  /** The last row before the added ones. */
  const after = useRef<string | null>(null)
  useEffect(() => {
    if (after.current === null) return
    const added = versions.findIndex(({ commit }) => commit === after.current) + 1
    if (added === 0 || added >= shown) return
    after.current = null
    if (document.activeElement !== button.current && !focusLost()) return
    list.current?.children[added]?.querySelector<HTMLElement>('a, button')?.focus()
  }, [list, button, versions, shown])
  return () => {
    after.current = versions[shown - 1]?.commit ?? null
  }
}
