import { describe, expect, it } from 'vitest'
import {
  COMMIT_SHA_PATTERN,
  isHiddenSiteName,
  isReservedSiteName,
  isSecretSiteName,
  isUnsafeSiteSegment,
  PAGE_INFO_FILE,
  SYNC_SCRIPT_FILE,
} from './site.ts'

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

describe('isSecretSiteName', () => {
  it.each([
    '.env',
    '.ENV',
    '.env.local',
    '.env.production',
    '.npmrc',
    '.netrc',
    '.pgpass',
    '.git-credentials',
    '.dev.vars',
    'id_rsa',
    'id_ed25519',
    'server.pem',
    'SERVER.KEY',
    'cert.pfx',
    'cert.p12',
    'putty.PPK',
    '.pem',
  ])('flags %s', (name) => {
    expect(isSecretSiteName(name)).toBe(true)
  })

  it.each(['env', 'a.env', '.environment', '.gitignore', '.nojekyll', '.well-known', 'id_rsa.pub', 'index.html'])(
    'allows %s',
    (name) => {
      expect(isSecretSiteName(name)).toBe(false)
    },
  )

  it.each(['key.html', 'pem', 'keys', 'a.key.js', 'monkey'])('allows %s, which only mentions a key', (name) => {
    expect(isSecretSiteName(name)).toBe(false)
  })
})

describe('isHiddenSiteName', () => {
  it.each(['.vscode', '.gitignore', '.env', '.cache', '.well-known.bak', '.nojekyll2'])('flags %s', (name) => {
    expect(isHiddenSiteName(name)).toBe(true)
  })

  it.each(['.well-known', '.nojekyll', 'index.html', 'a.b', '_headers'])('allows %s', (name) => {
    expect(isHiddenSiteName(name)).toBe(false)
  })
})

describe('isUnsafeSiteSegment', () => {
  it.each([
    ['a backslash', '__hub\\page.json'],
    ['a NUL', 'a\u0000b'],
    ['a newline', 'a\nb'],
    ['a unit separator', 'a\u001fb'],
    ['DEL', 'a\u007fb'],
    ['a trailing dot', 'index.html.'],
    ['a trailing space', 'docs '],
  ])('flags a name with %s', (_case, name) => {
    expect(isUnsafeSiteSegment(name)).toBe(true)
  })

  it.each(['index.html', 'Ghi chú (1).txt', '.well-known', 'a b.txt', 'é'])('allows %j', (name) => {
    expect(isUnsafeSiteSegment(name)).toBe(false)
  })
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
