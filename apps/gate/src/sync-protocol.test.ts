import { SYNC_SCRIPT_FILE } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { SYNC_SCRIPT_TAG } from './build/html.ts'
import { SYNC_SCRIPT_PATH } from './sync-protocol.ts'

// sync-protocol.ts has no imports (it is bundled into sync.js and run by the e2e test double with plain Node), so it
// repeats the path that prepare-site writes the script to; this keeps the two in step.
describe('sync script path', () => {
  it('is where prepare-site writes sync.js and what the injected tag loads', () => {
    expect(SYNC_SCRIPT_PATH).toBe(`/${SYNC_SCRIPT_FILE}`)
    expect(SYNC_SCRIPT_TAG).toBe(`<script src="${SYNC_SCRIPT_PATH}"></script>`)
  })
})
