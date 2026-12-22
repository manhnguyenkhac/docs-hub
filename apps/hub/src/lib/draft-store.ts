import { z } from 'zod'
import { MetaDraftSchema } from './meta-form'

// Typed text of the metadata form, kept for this tab so an accidental reload does not lose it. File contents and
// pasted HTML are never stored.

const StoredDraftSchema = z.object({
  draft: MetaDraftSchema,
  /** The saved values the owner started from, to move the text onto a version that changed meanwhile. */
  saved: MetaDraftSchema,
  /** Publish screen only. */
  slug: z.string().optional(),
  slugEdited: z.boolean().optional(),
  note: z.string().optional(),
})
export type StoredDraft = z.infer<typeof StoredDraftSchema>

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const PREFIX = 'docs-hub:draft:'
export const publishDraftKey = (slug: string | null) => `${PREFIX}publish:${slug ?? ''}`
export const metaDraftKey = (slug: string) => `${PREFIX}meta:${slug}`

/** A browser with storage turned off only loses the reload safety. */
function attempt<T>(action: () => T): T | null {
  try {
    return action()
  } catch {
    return null
  }
}

export function loadDraft(key: string, store: () => Store = () => sessionStorage): StoredDraft | null {
  const value = attempt(() => JSON.parse(store().getItem(key) ?? 'null'))
  const parsed = StoredDraftSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function saveDraft(key: string, draft: StoredDraft, store: () => Store = () => sessionStorage): void {
  attempt(() => store().setItem(key, JSON.stringify(draft)))
}

export function clearDraft(key: string, store: () => Store = () => sessionStorage): void {
  attempt(() => store().removeItem(key))
}
