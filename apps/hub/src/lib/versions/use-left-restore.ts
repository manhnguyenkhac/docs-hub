import { CommitResponseSchema, type CustomerChange } from '@docs-hub/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { restoreKey } from '../api-versions'
import { restoreErrorMessage, restoreUnclear } from './errors'

/** `source`: the commit of the version that was restored. */
export type LeftRestore = { source: unknown } & (
  | { status: 'running' }
  /** `unclear`: the answer about the customer that the hub may have used although its own answer got lost. */
  | { status: 'failed'; message: string; unclear: CustomerChange | null }
  | { status: 'done'; commit: string; accessReset: 'done' | 'pending' | undefined }
)

/** Restores that ended while the screen of their page was open, or whose end it told later: no news any more. */
const told = new WeakSet<object>()

/**
 * The restore of this page that the owner left running when they closed its dialog and went to another screen. Its
 * dialog is gone, so the screen tells what became of it, also when it ended before they came back. An error stays
 * until the next restore starts.
 */
export function useLeftRestore(slug: string): LeftRestore | null {
  const mutations = useQueryClient().getMutationCache()
  const [left, setLeft] = useState(() => {
    const last = mutations.findAll({ mutationKey: restoreKey(slug) }).at(-1)
    return last && !told.has(last) ? { mutation: last, state: last.state } : null
  })
  useEffect(() => {
    const read = () => {
      const restores = mutations.findAll({ mutationKey: restoreKey(slug) })
      for (const restore of restores) {
        if (restore.state.status === 'success' || restore.state.status === 'error') told.add(restore)
      }
      setLeft((now) => {
        if (!now) return null
        const { mutation } = now
        if (mutation.state.status === 'error' && restores.at(-1) !== mutation) return null
        return mutation.state === now.state ? now : { mutation, state: mutation.state }
      })
    }
    read()
    return mutations.subscribe(read)
  }, [mutations, slug])

  if (!left) return null
  const { status, error, data, variables } = left.state
  const source = left.mutation.options.mutationKey?.at(-1)
  if (status === 'pending') return { source, status: 'running' }
  if (status === 'error') {
    const unclear = restoreUnclear(error) ? ((variables ?? null) as CustomerChange | null) : null
    return { source, status: 'failed', message: restoreErrorMessage(error), unclear }
  }
  const made = CommitResponseSchema.safeParse(data)
  return made.success ? { source, status: 'done', commit: made.data.commit, accessReset: made.data.accessReset } : null
}
