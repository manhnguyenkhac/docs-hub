import {
  type AccessReset,
  type CustomerChange,
  PublishError,
  type PublishOptions,
  type PublishProgress,
  publishPage,
} from '@docs-hub/shared'
import { useEffect, useRef, useState } from 'react'
import { isOffline, whenOnline } from '@/lib/api-access'
import { hubFetch } from '@/lib/api-publish'
import { withGivenAway } from '@/lib/customer-outcome'
import { errorMessage, failureMessage, publishErrorCode } from '@/lib/publish-errors'

export type PublishJob = Pick<
  PublishOptions,
  'slug' | 'meta' | 'files' | 'base' | 'note' | 'customerChange' | 'customer' | 'deleteCopiesFor'
>

export type PublishState =
  | { status: 'idle' }
  | { status: 'running'; progress: PublishProgress }
  | {
      status: 'failed'
      code: string
      message: string
      /** The address this attempt was for; the form may show another one by now. */
      slug: string
      /** "Taken" or "changed", probably by an earlier attempt of the same version whose answer was lost. */
      maybeDone: boolean
      /** With `maybeDone`: the answer about the customer that the earlier attempt sent, used if it went through. */
      sentChange: CustomerChange | null
    }
  | { status: 'done' }

/** A pause that ends at once when the owner cancels. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/**
 * Runs one publish at a time and keeps its progress for the screen; leaving the screen cancels it. `onAsked` gets the
 * names for which the hub wants to delete the copies of the page's data first (409 copies_deletion_required).
 */
export function usePublish(
  onDone: (job: PublishJob, commit: string, accessReset?: AccessReset) => void,
  onAsked: (names: readonly string[]) => void,
) {
  const [state, setState] = useState<PublishState>({ status: 'idle' })
  const controller = useRef<AbortController | null>(null)
  /**
   * Attempts (address and version replaced) whose answer was lost, with the answer about the customer they sent: the
   * hub may have published them so.
   */
  const unanswered = useRef(new Map<string, CustomerChange | null>())
  useEffect(() => () => controller.current?.abort(), [])

  const start = async (job: PublishJob): Promise<void> => {
    const current = new AbortController()
    controller.current = current
    const { signal } = current
    let progress: PublishProgress = {
      phase: 'upload',
      filesDone: 0,
      filesTotal: job.files.length,
      bytesDone: 0,
      bytesTotal: job.files.reduce((sum, file) => sum + file.size, 0),
    }
    const report = (next: PublishProgress) => {
      // A wait before sending the commit again is reported as an upload; the commit phase does not go back.
      progress = { ...next, phase: progress.phase === 'commit' ? 'commit' : next.phase }
      setState({ status: 'running', progress })
    }
    report(progress)
    let accessReset: AccessReset | undefined
    try {
      // Without a network nothing is sent, so the screen can say so instead of "not known".
      const commit = await whenOnline(() =>
        publishPage({
          ...job,
          hub: hubFetch(signal),
          signal,
          onProgress: report,
          // The files went up, then the network went away: the commit is not sent either.
          beforeCommit: async () => {
            if (isOffline()) throw new PublishError('not_committed')
          },
          onCommitted: (answer) => {
            accessReset = answer.accessReset
          },
          sleep: async (ms) => {
            await pause(ms, signal)
            const { waiting: _, ...rest } = progress
            report(rest)
          },
        }),
      )
      setState({ status: 'done' })
      onDone(job, commit, accessReset)
    } catch (error) {
      const code = publishErrorCode(error, progress.phase)
      const attempt = `${job.slug} ${job.base?.tree ?? ''}`
      // The first one: if it went through, the next ones on the same version were refused.
      if (code === 'commit_unknown' && !unanswered.current.has(attempt)) {
        unanswered.current.set(attempt, job.customerChange ?? null)
      }
      if (code === 'copies_deletion_required' && error instanceof PublishError) onAsked(error.exclusions)
      const maybeDone = unanswered.current.has(attempt) && (code === 'slug_taken' || code === 'page_changed')
      setState({
        status: 'failed',
        code,
        message: withGivenAway(code === 'commit_unknown' ? errorMessage(code) : failureMessage(error), error),
        slug: job.slug,
        maybeDone,
        sentChange: maybeDone ? (unanswered.current.get(attempt) ?? null) : null,
      })
    }
  }

  return { state, start, cancel: () => controller.current?.abort(), reset: () => setState({ status: 'idle' }) }
}
