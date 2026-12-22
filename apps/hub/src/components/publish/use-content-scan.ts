import { isScannable, PUBLISH_MAX_FILES, type ScanFinding, SITE_MAX_FILE_BYTES, scanText } from '@docs-hub/shared'
import { useEffect, useState } from 'react'
import type { ChosenFile } from '@/lib/site-files'

/** Waits for a pause in typing before reading a pasted page again. */
const DELAY_MS = 250

/**
 * Looks through the chosen files on the device, one at a time; `pending` until the last choice was read. Files that
 * are refused anyway (too many, too large) are not read.
 */
export function useContentScan(files: readonly ChosenFile[]): { findings: ScanFinding[]; pending: boolean } {
  const [result, setResult] = useState<{ files: readonly ChosenFile[]; findings: ScanFinding[] }>({
    files: [],
    findings: [],
  })
  useEffect(() => {
    let stale = false
    const timer = setTimeout(async () => {
      const findings: ScanFinding[] = []
      for (const { path, blob } of files.length > PUBLISH_MAX_FILES ? [] : files) {
        if (stale) return
        // A file that cannot be read is reported when it is sent.
        if (isScannable(path) && blob.size <= SITE_MAX_FILE_BYTES)
          findings.push(...scanText(path, await blob.text().catch(() => '')))
      }
      if (!stale) setResult({ files, findings })
    }, DELAY_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [files])
  // Findings of an earlier choice never stand next to the new one.
  const current = result.files === files
  return { findings: current ? result.findings : [], pending: !current && files.length > 0 }
}
