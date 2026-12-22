import { describe, expect, it } from 'vitest'
import { isPendingRestore, isSyncMeta, newSyncMeta } from './meta'

const deviceId = '0f8fad5b-d9cb-469f-a165-70867728950e'
const fresh = { ...newSyncMeta(), deviceId }

describe('meta', () => {
  it('isSyncMeta accepts stored metadata in the expected shape', () => {
    expect(isSyncMeta(fresh)).toBe(true)
    expect(isSyncMeta({ ...fresh, lastPushed: { checksum: 'ab'.repeat(32), id: 3 }, baseVersion: 3 })).toBe(true)
    expect(isSyncMeta({ ...fresh, baseCreatedAt: 5, changedAt: 6, clockSkew: -3_600_000 })).toBe(true)
    expect(isSyncMeta({ ...fresh, restored: { ok: true, conflict: false } })).toBe(true)
    expect(isSyncMeta({ ...fresh, restored: { ok: false, conflict: false, tries: 2 }, reset: 7 })).toBe(true)
    expect(isSyncMeta(newSyncMeta())).toBe(true)
    expect(isSyncMeta({ ...fresh, gaveUp: true })).toBe(true)
    // Written before that field existed.
    const { gaveUp: _, ...older } = fresh
    expect(isSyncMeta(older)).toBe(true)
  })

  it('isSyncMeta rejects anything else, so a corrupted or forged record gets a new device id', () => {
    for (const bad of [
      null,
      'x',
      { ...fresh, deviceId: '' },
      { ...fresh, deviceId: 'dev-a' },
      { ...fresh, deviceId: `${deviceId}x` },
      { ...fresh, deviceId: deviceId.toUpperCase() },
      { ...fresh, deviceId: 'thiết-bị-0000-0000-0000-000000000000' },
      { ...fresh, lastPushed: undefined },
      { ...fresh, lastPushed: { checksum: 'a' } },
      { ...fresh, lastPushed: { checksum: 'a', id: 1.5 } },
      { ...fresh, baseVersion: '3' },
      { ...fresh, baseVersion: 0 },
      { ...fresh, baseCreatedAt: undefined },
      { ...fresh, changedAt: '6' },
      { ...fresh, clockSkew: Number.NaN },
      { ...fresh, restored: { ok: 1, conflict: false } },
      { ...fresh, restored: { ok: false, conflict: false, tries: '2' } },
      { ...fresh, startedEmpty: undefined },
      { ...fresh, reset: undefined },
      { ...fresh, gaveUp: 'yes' },
    ]) {
      expect(isSyncMeta(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('isPendingRestore accepts a record that names a snapshot and holds data to write', () => {
    const payload = { checksum: 'ab'.repeat(32), chunks: [new Uint8Array(2)] }
    const pending = { id: 3, createdAt: 5, conflict: false, next: payload, previous: payload }
    expect(isPendingRestore(pending)).toBe(true)
    expect(isPendingRestore({ ...pending, previous: null })).toBe(true)
    for (const bad of [undefined, 'x', { ...pending, id: 0 }, { ...pending, next: null }]) {
      expect(isPendingRestore(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})
