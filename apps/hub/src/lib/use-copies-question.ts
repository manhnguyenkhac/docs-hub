import { namesWithout, type PageExclusions, type PageMetaResponse } from '@docs-hub/shared'
import { useState } from 'react'
import { type AskedByHub, namesToAgree } from './sync-exclusions'

/**
 * Whether the owner agrees that the hub deletes the copies of the page's data that it keeps, because names join the
 * list of what stays on the device. Asked as soon as the form knows, and again when the hub itself asks (409).
 */
export function useCopiesQuestion(base: PageMetaResponse | null, next: PageExclusions) {
  const [asked, setAsked] = useState<AskedByHub | null>(null)
  const [agreed, setAgreed] = useState<readonly string[]>([])
  const names = namesToAgree(base, next, asked)
  return {
    /** The names to agree to; empty when there is nothing to ask. */
    names,
    /** The answer counts for the names it was given for: another one asks again. */
    isAgreed: namesWithout(names, agreed).length === 0,
    onAgree: (yes: boolean) => setAgreed(yes ? names : []),
    /** The last answer of the hub that asked: the question takes the focus. */
    asked,
    /** Takes the names from the hub's refusal. */
    onAsked: (names: readonly string[]) => {
      if (names.length > 0) setAsked({ tree: base?.tree ?? '', names, sent: next.names })
    },
  }
}
export type CopiesQuestion = ReturnType<typeof useCopiesQuestion>
