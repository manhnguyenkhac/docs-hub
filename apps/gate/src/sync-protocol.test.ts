import { SYNC_SCRIPT_FILE } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { SYNC_SCRIPT_TAG } from './build/html.ts'
import { SYNC_CHUNK_MAX_BYTES, SYNC_MAX_CHUNKS, SYNC_MAX_PAYLOAD_BYTES, SYNC_SCRIPT_PATH } from './sync-protocol.ts'

// sync-protocol.ts imports nothing that has imports (it is bundled into sync.js and run by the e2e test double with
// plain Node), so it repeats the path that prepare-site writes the script to; this keeps the two in step.
describe('sync script path', () => {
  it('is where prepare-site writes sync.js and what the injected tag loads', () => {
    expect(SYNC_SCRIPT_PATH).toBe(`/${SYNC_SCRIPT_FILE}`)
    expect(SYNC_SCRIPT_TAG).toBe(`<script src="${SYNC_SCRIPT_PATH}"></script>`)
  })
})

describe('chunk limits', () => {
  it('the largest payload fits even when every chunk is cut 3 bytes short at a character boundary', () => {
    expect(SYNC_MAX_CHUNKS).toBe(81)
    expect(SYNC_MAX_CHUNKS * (SYNC_CHUNK_MAX_BYTES - 3)).toBeGreaterThanOrEqual(SYNC_MAX_PAYLOAD_BYTES)
    expect((SYNC_MAX_CHUNKS - 1) * (SYNC_CHUNK_MAX_BYTES - 3)).toBeLessThan(SYNC_MAX_PAYLOAD_BYTES)
  })
})
