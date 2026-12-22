import { CommitResponseSchema, type CustomerChange } from '@docs-hub/shared'
import { type Mutation, type MutationCache, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { restoreKey } from '../api-versions'
import { type RestoreAttempt, unclearAnswer } from './errors'

/** `source`: the commit of the version that was restored. */
export type LeftRestore = { source: unknown } & (
  | { status: 'running' }
  /** `sent`: the answer about the customer that went with it; `unclear`: see unclearAnswer. */
  | { status: 'failed'; error: unknown; sent: CustomerChange | null; unclear: CustomerChange | null }
  | { status: 'done'; commit: string; accessReset: 'done' | 'pending' | undefined }
)

/** Restores whose end was on the screen of their page: no news any more. */
const told = new WeakSet<object>()

const restoresOf = (mutations: MutationCache, slug: string) => mutations.findAll({ mutationKey: restoreKey(slug) })

const attemptOf = ({ options, state }: Mutation): RestoreAttempt => ({
  version: options.mutationKey?.at(-1),
  sent: (state.variables ?? null) as CustomerChange | null,
  status: state.status,
  error: state.error,
})

/** The answer that the hub may have used in an earlier attempt to restore this version, or in the last one. */
export function useUnclearAnswer(slug: string, version: string): CustomerChange | null {
  return unclearAnswer(restoresOf(useQueryClient().getMutationCache(), slug).map(attemptOf), version)
}

/**
 * The restore of this page that the owner left running when they closed its dialog and went to another screen. Its
 * dialog is gone, so the screen tells what became of it, also when it ended before they came back. An error stays
 * until the next restore starts.
 */
export function useLeftRestore(slug: string): LeftRestore | null {
  const mutations = useQueryClient().getMutationCache()
  const [left, setLeft] = useState(() => {
    const last = restoresOf(mutations, slug).at(-1)
    return last && !told.has(last) ? { mutation: last, state: last.state } : null
  })
  useEffect(() => {
    const read = () =>
      setLeft((now) => {
        if (!now) return null
        const { mutation } = now
        if (mutation.state.status === 'error' && restoresOf(mutations, slug).at(-1) !== mutation) return null
        return mutation.state === now.state ? now : { mutation, state: mutation.state }
      })
    read()
    return mutations.subscribe(read)
  }, [mutations, slug])

  if (!left) return null
  const { version: source, sent, status, error } = attemptOf(left.mutation)
  if (status === 'pending') return { source, status: 'running' }
  if (status === 'error') {
    const unclear = unclearAnswer(restoresOf(mutations, slug).map(attemptOf), source)
    return { source, status: 'failed', error, sent, unclear }
  }
  const made = CommitResponseSchema.safeParse(left.state.data)
  return made.success ? { source, status: 'done', commit: made.data.commit, accessReset: made.data.accessReset } : null
}

/**
 * Counts every restore of this page that ends, or has ended, as told while `shown`: the screen shows the list and its
 * messages. While it only says that the list cannot be loaded, the news waits for the next visit.
 */
export function useTellRestores(slug: string, shown: boolean): void {
  const mutations = useQueryClient().getMutationCache()
  useEffect(() => {
    if (!shown) return
    const tell = () => {
      for (const restore of restoresOf(mutations, slug)) {
        if (restore.state.status === 'success' || restore.state.status === 'error') told.add(restore)
      }
    }
    tell()
    return mutations.subscribe(tell)
  }, [mutations, slug, shown])
}
