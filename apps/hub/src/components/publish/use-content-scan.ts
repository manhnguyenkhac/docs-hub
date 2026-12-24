import {
  ENCODING_PREFIX_LENGTH,
  isUnsupportedEncoding,
  PUBLISH_MAX_FILES,
  type ScanFinding,
  SITE_MAX_FILE_BYTES,
  scanFile,
} from '@docs-hub/shared'
import { useEffect, useState } from 'react'
import { type ChosenFile, isHtml } from '@/lib/site-files'

/** Waits for a pause in typing before reading a pasted page again. */
const DELAY_MS = 250

interface Scan {
  findings: ScanFinding[]
  /** The first HTML file that sync.js cannot be put into (prepare-site refuses it when the page syncs). */
  unsyncable: string | undefined
}
const NOTHING: Scan = { findings: [], unsyncable: undefined }

const readStart = async (blob: Blob, bytes?: number) => new Uint8Array(await blob.slice(0, bytes).arrayBuffer())

async function isUnsyncable({ path, blob }: ChosenFile): Promise<boolean> {
  if (!isHtml(path)) return false
  // A file that cannot be read any more is reported when it is sent.
  const start = await readStart(blob, ENCODING_PREFIX_LENGTH).catch(() => null)
  return start !== null && isUnsupportedEncoding(start)
}

/**
 * Looks through the chosen files on the device, one at a time; `pending` until the last choice was read. Files that
 * are refused anyway (too many, too large) are not read.
 */
export function useContentScan(files: readonly ChosenFile[]): Scan & { pending: boolean } {
  const [result, setResult] = useState<Scan & { files: readonly ChosenFile[] }>({ files: [], ...NOTHING })
  useEffect(() => {
    let stale = false
    const timer = setTimeout(async () => {
      const scan: Scan = { ...NOTHING, findings: [] }
      for (const file of files.length > PUBLISH_MAX_FILES ? [] : files) {
        if (stale) return
        const { path, blob } = file
        if (blob.size > SITE_MAX_FILE_BYTES) continue
        scan.findings.push(...(await scanFile(path, (bytes) => readStart(blob, bytes))))
        if (!scan.unsyncable && (await isUnsyncable(file))) scan.unsyncable = path
      }
      if (!stale) setResult({ files, ...scan })
    }, DELAY_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [files])
  // Findings of an earlier choice never stand next to the new one.
  const current = result.files === files
  const { findings, unsyncable } = current ? result : NOTHING
  return { findings, unsyncable, pending: !current && files.length > 0 }
}
