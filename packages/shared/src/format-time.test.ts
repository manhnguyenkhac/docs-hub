import { afterEach, expect, it, vi } from 'vitest'
import { formatDateTime } from './format-time.ts'

afterEach(() => vi.unstubAllEnvs())

it.each(['America/New_York', 'Pacific/Auckland'])('writes Vietnamese time on a device in %s', (zone) => {
  vi.stubEnv('TZ', zone)
  // The device really has this time zone.
  expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone)
  expect(formatDateTime('2026-12-31T17:00:00.000Z')).toBe('01/01/2027 00:00')
  expect(formatDateTime(Date.UTC(2026, 2, 1, 4, 5))).toBe('01/03/2026 11:05')
})

it('shows text that is not a time as it is', () => {
  expect(formatDateTime('không phải ngày')).toBe('không phải ngày')
})
