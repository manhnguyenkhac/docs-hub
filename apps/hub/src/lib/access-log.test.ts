import type { AccessLogEntry } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { groupByDay, placeOf } from './access-log'

const entry = (id: number, at: string): AccessLogEntry => ({
  id,
  at,
  slug: 'cai-dat',
  title: 'Cài đặt máy chủ',
  kind: 'owner',
  path: '/',
})

describe('groupByDay', () => {
  // 09:00 on 22/12/2026 in Vietnam.
  const NOW = Date.parse('2026-12-22T02:00:00.000Z')

  it('starts a day at midnight in Vietnam, whatever the time zone of the device', () => {
    const entries = [
      entry(5, '2026-12-22T01:59:00.000Z'),
      entry(4, '2026-12-21T17:00:00.000Z'),
      entry(3, '2026-12-21T16:59:59.999Z'),
      entry(2, '2026-12-20T17:00:00.000Z'),
      entry(1, '2026-12-20T16:59:00.000Z'),
    ]
    const days = groupByDay(entries, NOW).map(({ title, entries: ofDay }) => [
      title,
      ofDay.map(({ entry: { id }, time }) => `${id} ${time}`),
    ])
    expect(days).toEqual([
      ['Hôm nay, 22/12/2026', ['5 08:59', '4 00:00']],
      ['Hôm qua, 21/12/2026', ['3 23:59', '2 00:00']],
      ['20/12/2026', ['1 23:59']],
    ])
  })

  it('has no days without entries', () => {
    expect(groupByDay([], NOW)).toEqual([])
  })
})

describe('placeOf', () => {
  it.each([
    ['owner', '/', null],
    ['owner', '/sub/chi-tiet', '/sub/chi-tiet'],
    ['link', '/s%E1%BB%95-tay/b%C3%A0i%201.html', '/sổ-tay/bài 1.html'],
    ['denied', '/', null],
    ['denied', '/__hub/login', 'khi gửi mật khẩu'],
    ['denied', '/__hub/grant', 'khi mở từ hub'],
    ['denied', '/__hub/khac', '/__hub/khac'],
    // Cut in the middle of a letter, or never valid.
    ['denied', '/s%E1%BB', '/s%E1%BB'],
    ['denied', '/%', '/%'],
    // Right-to-left override, zero-width space, line break and line separator stay visible.
    ['denied', '/a%E2%80%AEb', '/a%E2%80%AEb'],
    ['denied', '/a%E2%80%8Bb', '/a%E2%80%8Bb'],
    ['denied', '/a%0Ab', '/a%0Ab'],
    ['denied', '/a%E2%80%A8b', '/a%E2%80%A8b'],
  ] as const)('%s %s → %s', (kind, path, place) => {
    expect(placeOf({ kind, path })).toBe(place)
  })
})
