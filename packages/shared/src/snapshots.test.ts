import { expect, it } from 'vitest'
import { IMPORT_DEVICE_ID, isImported, snapshotTime } from './snapshots.ts'

const RECEIVED = '2026-12-13T01:00:00.000Z'
const read = (createdAt: string | number) =>
  snapshotTime({ createdAt: new Date(createdAt).toISOString(), receivedAt: RECEIVED })

it('tells data nobody has changed from data with a date', () => {
  expect(read(1)).toEqual({ kind: 'unedited' })
  expect(read(1e12 - 1)).toEqual({ kind: 'unedited' })
  expect(read(1e12)).toEqual({ kind: 'edited', at: '2001-09-09T01:46:40.000Z' })
})

it('tells a copy the owner chose again from one a device sent', () => {
  expect(read('2026-12-12T20:00:00.000Z')).toEqual({ kind: 'edited', at: '2026-12-12T20:00:00.000Z' })
  // The clocks of two servers differ a little.
  expect(read('2026-12-13T01:00:30.000Z').kind).toBe('edited')
  expect(read('2026-12-13T02:00:00.000Z')).toEqual({ kind: 'reused', at: '2026-12-13T02:00:00.000Z' })
})

it('tells a copy that came from a backup from one of a device', () => {
  expect(isImported(IMPORT_DEVICE_ID)).toBe(true)
  expect(isImported(IMPORT_DEVICE_ID.slice(0, 8))).toBe(true)
  expect(isImported('00000001')).toBe(false)
  expect(isImported('0')).toBe(false)
  expect(isImported('')).toBe(false)
})
