import type { CompareJob, CompareResult } from './compare'
import { renderDiff } from './diff-html'
import { compareTexts } from './line-diff'

// Compares two versions of a text file off the main thread: a file can have megabytes of text (D-14).

/** Time for the comparison itself; the caller also stops the whole worker after COMPARE_TIMEOUT_MS. */
const DIFF_TIMEOUT_MS = 8_000

async function readText(blob: Blob | null): Promise<string | null> {
  if (!blob) return ''
  try {
    // `fatal`: a file that is not UTF-8 is binary to us. `ignoreBOM` keeps a byte order mark, which is a difference too.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await blob.arrayBuffer())
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

async function compare({ oldBlob, newBlob, kind, maxRows }: CompareJob): Promise<CompareResult> {
  const [oldText, newText] = await Promise.all([readText(oldBlob), readText(newBlob)])
  if (oldText === null || newText === null) return { status: 'not-text' }
  const diff = compareTexts(oldText, newText, { kind, maxRows, timeout: DIFF_TIMEOUT_MS })
  if (!diff) return { status: 'too-different' }
  const { hunks, ...counts } = diff
  return { status: 'done', html: hunks.length > 0 ? renderDiff(hunks) : '', ...counts }
}

addEventListener('message', (event: MessageEvent<CompareJob>) => {
  void compare(event.data).then(
    (result) => postMessage(result),
    // The text may be in the error: only its name leaves the worker.
    (error: unknown) => postMessage({ status: 'failed', reason: error instanceof Error ? error.name : 'unknown' }),
  )
})
