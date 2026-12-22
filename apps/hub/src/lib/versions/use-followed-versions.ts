import type { PageVersion } from '@docs-hub/shared'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { pagesQuery } from '../api'
import { versionsQuery } from '../api-versions'
import { type DeployState, deployState, flattenVersions } from './history'
import { useSessionEnd } from './use-session-end'

const POLL_MS = 10_000
/** A deploy takes a few minutes. One that is not through by then needs a look, not more requests. */
const FOLLOW_MS = 10 * 60_000

/**
 * The versions of a page, asked for again every few seconds while `follow` names commits whose deploy has no result.
 * TanStack Query pauses that when the screen is hidden. `stopped` is true when they took too long.
 */
export function useFollowedVersions(slug: string, follow: (versions: PageVersion[]) => string[]) {
  const queryClient = useQueryClient()
  const keyOf = (versions: PageVersion[]) => follow(versions).join(' ')
  /** The commits that were given up; others start anew. */
  const [stoppedFor, setStoppedFor] = useState('')
  const list = useInfiniteQuery({
    ...versionsQuery(slug),
    refetchInterval: ({ state }) => {
      const key = keyOf(flattenVersions(state.data?.pages ?? []))
      return key !== '' && key !== stoppedFor && POLL_MS
    },
  })
  const versions = useMemo(() => flattenVersions(list.data?.pages ?? []), [list.data])
  const key = keyOf(versions)
  useSessionEnd(list.error)

  useEffect(() => {
    if (key === '') return
    const timer = setTimeout(() => setStoppedFor(key), FOLLOW_MS)
    return () => clearTimeout(timer)
  }, [key])

  // The catalog shows the deploy state of the page as well: refresh it once a deploy has settled.
  const followed = useRef(key)
  useEffect(() => {
    if (followed.current !== '' && key === '') {
      void queryClient.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
    }
    followed.current = key
  }, [key, queryClient])

  return { list, versions, stopped: key !== '' && key === stoppedFor }
}

/** `unknown`: the last look failed, the next one comes by itself. `stopped`: it took too long to go on looking. */
export type DeployProgress = DeployState | 'unknown' | 'stopped'

/** Follows the deploy of the version that this screen has just made; null when there is none to follow. */
export function useDeployProgress(slug: string, commit: string): DeployProgress
export function useDeployProgress(slug: string, commit: string | null): DeployProgress | null
export function useDeployProgress(slug: string, commit: string | null): DeployProgress | null {
  const { list, versions, stopped } = useFollowedVersions(slug, (loaded) =>
    commit !== null && deployState(loaded, commit) === 'waiting' ? [commit] : [],
  )
  if (commit === null) return null
  const state = deployState(versions, commit)
  if (state !== 'waiting') return state
  return stopped ? 'stopped' : list.isError ? 'unknown' : 'waiting'
}
