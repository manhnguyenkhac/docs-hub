import type { PageVersion } from '@docs-hub/shared'
import { expect, it } from 'vitest'
import { formatBytes, formatNumber, versionName, versionOptions, versionOrigin } from './labels'

it('formatBytes uses a decimal comma', () => {
  expect([0, 1023, 1536, 3.5 * 1024 * 1024].map(formatBytes)).toEqual(['0 B', '1023 B', '1,5 KB', '3,5 MB'])
})

it('formatNumber groups thousands with dots', () => {
  expect([0, 999, 1000, 12345, 1234567].map(formatNumber)).toEqual(['0', '999', '1.000', '12.345', '1.234.567'])
})

const version = (letter: string, message: string, createdAt = '2026-12-01T01:00:00.000Z'): PageVersion => ({
  commit: letter.repeat(40),
  message,
  createdAt,
  source: 'hub',
  deployStatus: 'live',
  current: false,
})

it('names a version and says where it came from', () => {
  const archived = version('a', 'meta(thu): Trang thử')
  expect([versionName('thu', archived), versionOrigin('thu', archived)]).toEqual([
    'Sửa thông tin: Trang thử',
    'Sửa thông tin',
  ])
  const pushed = { ...version('b', ''), source: 'push' } as const
  expect([versionName('thu', pushed), versionOrigin('thu', pushed)]).toEqual(['bbbbbbb', 'Push từ máy tính'])
  const built = { ...version('c', 'publish(thu): Build từ commit 1a2b3c4'), source: 'app-build' } as const
  expect([versionName('thu', built), versionOrigin('thu', built)]).toEqual([
    'Build từ commit 1a2b3c4',
    'Build từ repo ứng dụng',
  ])
})

it('versionOptions tells apart the versions that would read the same', () => {
  const options = versionOptions('thu', [
    version('a', 'publish(thu): Trang thử'),
    version('b', 'publish(thu): Trang thử'),
    version('c', 'meta(thu): Trang thử'),
    version('d', 'publish(thu): Trang thử', '2026-12-01T01:01:00.000Z'),
  ])
  expect([...options.values()]).toEqual([
    '01/12/2026 08:00 · aaaaaaa · Trang thử',
    '01/12/2026 08:00 · bbbbbbb · Trang thử',
    '01/12/2026 08:00 · Sửa thông tin: Trang thử',
    '01/12/2026 08:01 · Trang thử',
  ])
})
