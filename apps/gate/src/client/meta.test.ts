import { describe, expect, it } from 'vitest'
import { isSyncMeta } from './meta'

const deviceId = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe('meta', () => {
  it('isSyncMeta accepts stored metadata in the expected shape', () => {
    expect(isSyncMeta({ deviceId, lastPushed: null, baseVersion: null })).toBe(true)
    expect(isSyncMeta({ deviceId, lastPushed: { checksum: 'ab'.repeat(32), id: 3 }, baseVersion: 3 })).toBe(true)
    expect(isSyncMeta({ deviceId: crypto.randomUUID(), lastPushed: null, baseVersion: null })).toBe(true)
  })

  it('isSyncMeta rejects anything else, so a corrupted or forged record gets a new device id', () => {
    for (const bad of [
      null,
      'x',
      { deviceId: '', lastPushed: null, baseVersion: null },
      { deviceId: 'dev-a', lastPushed: null, baseVersion: null },
      { deviceId: `${deviceId}x`, lastPushed: null, baseVersion: null },
      { deviceId: deviceId.toUpperCase(), lastPushed: null, baseVersion: null },
      { deviceId: 'thiết-bị-0000-0000-0000-000000000000', lastPushed: null, baseVersion: null },
      { deviceId, lastPushed: undefined, baseVersion: null },
      { deviceId, lastPushed: { checksum: 'a' }, baseVersion: null },
      { deviceId, lastPushed: { checksum: 'a', id: 1.5 }, baseVersion: null },
      { deviceId, lastPushed: null, baseVersion: '3' },
      { deviceId, lastPushed: null, baseVersion: 0 },
    ]) {
      expect(isSyncMeta(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})
