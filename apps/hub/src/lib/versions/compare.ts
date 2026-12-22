import type { SourceKind } from './source-lines'

export interface CompareJob {
  /** null when the file does not exist in that version. */
  oldBlob: Blob | null
  newBlob: Blob | null
  kind: SourceKind
  /** Differing lines to show at most. */
  maxRows: number
}

export type CompareResult =
  | {
      status: 'done'
      /** From diff2html with every line of content escaped; empty when no line differs. */
      html: string
      added: number
      removed: number
      shown: number
      hidden: number
      /** Long lines were broken up for reading, so the line numbers are not those of the file. */
      formatted: boolean
    }
  /** Not UTF-8 text. */
  | { status: 'not-text' }
  | { status: 'too-different' }
  /** Not finished after COMPARE_TIMEOUT_MS. */
  | { status: 'timeout' }
  | { status: 'failed'; reason: string }

/** The worker is stopped after this time, whatever it is doing. */
export const COMPARE_TIMEOUT_MS = 20_000

/** Each worker holds the text of both versions: one for every open file would not fit in the memory of a phone tab. */
const MAX_WORKERS = 2
let running = 0
/** Starts the next comparison; in the order they were asked for. */
const waiting = new Set<() => void>()

/** Resolves when a worker may start; aborting the signal gives up the place in the queue. */
function takeTurn(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const start = () => {
      signal.removeEventListener('abort', giveUp)
      waiting.delete(start)
      running += 1
      resolve()
    }
    const giveUp = () => {
      waiting.delete(start)
      reject(signal.reason)
    }
    if (running < MAX_WORKERS) return start()
    signal.addEventListener('abort', giveUp)
    waiting.add(start)
  })
}

function endTurn(): void {
  running -= 1
  const [next] = waiting
  next?.()
}

/**
 * Compares two versions of a file in its own worker, at most MAX_WORKERS at a time; aborting the signal stops the work
 * or the wait for a worker.
 */
export async function compareFiles(job: CompareJob, signal: AbortSignal): Promise<CompareResult> {
  await takeTurn(signal)
  return runWorker(job, signal).finally(endTurn)
}

function runWorker(job: CompareJob, signal: AbortSignal): Promise<CompareResult> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL('./compare.worker.ts', import.meta.url), { type: 'module' })
    const stop = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      worker.terminate()
    }
    const finish = (result: CompareResult) => {
      stop()
      resolve(result)
    }
    const onAbort = () => {
      stop()
      reject(signal.reason)
    }
    const timer = setTimeout(() => finish({ status: 'timeout' }), COMPARE_TIMEOUT_MS)
    signal.addEventListener('abort', onAbort)
    worker.addEventListener('message', (event: MessageEvent<CompareResult>) => finish(event.data))
    worker.addEventListener('error', () => finish({ status: 'failed', reason: 'worker_error' }))
    worker.postMessage(job)
  })
}
