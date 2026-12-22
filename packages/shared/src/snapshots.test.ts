import { expect, it } from 'vitest'
import { snapshotTime } from './snapshots.ts'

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
