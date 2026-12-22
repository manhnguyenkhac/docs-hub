import { CommitResponseSchema } from '@docs-hub/shared'
import { useMutationState, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { restoreKey } from '../api-versions'
import { restoreErrorMessage } from './errors'

export type LeftRestore =
  | { status: 'running' }
  | { status: 'failed'; message: string }
  | { status: 'done'; commit: string; accessReset: 'done' | 'pending' | undefined }

/**
 * A restore of this page that was already running when the screen opened: the owner closed its dialog, left and came
 * back. Its dialog is gone, so the screen tells what becomes of it.
 */
export function useLeftRestore(slug: string): LeftRestore | null {
  const filters = { mutationKey: restoreKey(slug) }
  const mutations = useQueryClient().getMutationCache()
  const [id] = useState(() => mutations.find({ ...filters, status: 'pending' })?.mutationId)
  const states = useMutationState({ filters, select: ({ mutationId, state }) => ({ mutationId, state }) })
  const left = id === undefined ? undefined : states.find(({ mutationId }) => mutationId === id)?.state
  if (left?.status === 'pending') return { status: 'running' }
  if (left?.status === 'error') return { status: 'failed', message: restoreErrorMessage(left.error) }
  const made = CommitResponseSchema.safeParse(left?.data)
  return made.success ? { status: 'done', commit: made.data.commit, accessReset: made.data.accessReset } : null
}
