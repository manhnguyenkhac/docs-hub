import { expect, it } from 'vitest'
import { payloadVersionOf, snapshotManifest } from './backup'

it('reads the payload version from the first characters only', () => {
  expect(payloadVersionOf('{"v":1,"localStorage')).toBe(1)
  expect(payloadVersionOf('{"v":12,"x')).toBe(12)
  for (const start of ['', '{"v":1', '{"v":"1",', '{"localStorage":[],"v":1,', ' {"v":1,']) {
    expect(payloadVersionOf(start)).toBeNull()
  }
})

it('a manifest says in words that nobody has edited the data', () => {
  const snapshot = { id: 1, createdAt: null, size: 2, checksum: 'c', deviceId: 'd' }
  expect(snapshotManifest('so-tay', snapshot, 1, []).createdAt).toBe('chưa ai sửa')
  const createdAt = '2026-12-13T01:00:00.000Z'
  expect(snapshotManifest('so-tay', { ...snapshot, createdAt }, 1, []).createdAt).toBe(createdAt)
})

it('a manifest says whose page it was, also that it was nobody’s, and nothing when that is not known', () => {
  const snapshot = { id: 1, createdAt: null, size: 2, checksum: 'c', deviceId: 'd' }
  expect(snapshotManifest('so-tay', snapshot, 1, [], 'Khách hàng A').customer).toBe('Khách hàng A')
  expect(snapshotManifest('so-tay', snapshot, 1, [], null).customer).toBeNull()
  expect(snapshotManifest('so-tay', snapshot, 1, [])).not.toHaveProperty('customer')
})
