import { describe, expect, it } from 'vitest'
import { COMMIT_SHA_PATTERN, isReservedSiteName, PAGE_INFO_FILE, SYNC_SCRIPT_FILE } from './site.ts'

describe('isReservedSiteName', () => {
  it.each([
    '__hub',
    '__HUB',
    '_worker.js',
    '_Worker.JS',
    '_routes.json',
    '_ROUTES.json',
    '_redirects',
    'functions',
    'Functions',
  ])('flags %s in any letter case', (name) => {
    expect(isReservedSiteName(name)).toBe(true)
  })

  it.each(['_headers', 'index.html', 'hub', '__hub.html', 'functions.html', 'assets', '_worker', 'redirects'])(
    'allows %s',
    (name) => {
      expect(isReservedSiteName(name)).toBe(false)
    },
  )
})

describe('COMMIT_SHA_PATTERN', () => {
  it('accepts 40 lowercase hex characters', () => {
    expect(COMMIT_SHA_PATTERN.test('0123456789abcdef0123456789abcdef01234567')).toBe(true)
  })

  it.each([
    ['39 characters', 'a'.repeat(39)],
    ['41 characters', 'a'.repeat(41)],
    ['uppercase', 'A'.repeat(40)],
    ['non-hex', 'g'.repeat(40)],
    ['empty', ''],
  ])('rejects %s', (_case, value) => {
    expect(COMMIT_SHA_PATTERN.test(value)).toBe(false)
  })
})

describe('deploy bundle paths', () => {
  it('live under /__hub/', () => {
    expect(PAGE_INFO_FILE).toBe('__hub/page.json')
    expect(SYNC_SCRIPT_FILE).toBe('__hub/sync.js')
  })
})
