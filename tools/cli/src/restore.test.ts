import { PageMetaSchema } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { hubError } from './errors.ts'
import type { HubClient } from './hub.ts'
import { executeRestore, type RestorePlan } from './restore.ts'

// Failures of the one request that restores. Everything else about restoring is tested through the command.

const plan: RestorePlan = {
  slug: 'demo',
  newPage: false,
  restoredFrom: 'a'.repeat(40),
  comparedWith: 'b'.repeat(40),
  meta: PageMetaSchema.parse({ title: 'T', type: 'note', project: 'P', status: 'active' }),
  files: [],
  bytes: 0,
  currentEntry: 'index.html',
  visibility: null,
  changes: null,
  warnings: [],
  metaChanges: [],
  customerChange: null,
  exclusions: { added: [], removed: [], kept: [], deletesCopies: false, isPaused: false },
}
const failing = (code: string) => {
  const hub = {
    listedPage: async () => undefined,
    versions: async () => ({ versions: [{ commit: plan.comparedWith }], nextPage: null }),
    restore: () => Promise.reject(hubError(code)),
  }
  return executeRestore(hub as unknown as HubClient, plan)
}

describe('executeRestore', () => {
  it.each(['timeout', 'aborted', 'network', 'bad_response', 'github_error', 'internal_error', 'http_502'])(
    'does not know after %s whether the version was made',
    (code) => expect(failing(code)).rejects.toMatchObject({ code: 'commit_unknown' }),
  )

  it.each(['head_moved', 'github_busy', 'version_not_found', 'http_302'])('knows after %s that it was not', (code) =>
    expect(failing(code)).rejects.toMatchObject({ code }),
  )
})
