import { syncExcludeAttribute } from '@docs-hub/shared/sync-exclude'
import { describe, expect, it } from 'vitest'
import { SYNC_EXCLUDE_MAX_PATTERN_LENGTH, SYNC_EXCLUDE_MAX_PATTERNS, SYNC_META_DB } from '../sync-protocol'
import { createExcludeMatcher, globMatch, parseExcludeAttribute } from './exclude'

describe('exclude', () => {
  it('globMatch: * matches any run, everything else literally (regex characters included)', () => {
    expect(globMatch('sb-*-auth-token*', 'sb-abcd-auth-token')).toBe(true)
    expect(globMatch('sb-*-auth-token*', 'sb-abcd-auth-token-code-verifier')).toBe(true)
    expect(globMatch('sb-*-auth-token*', 'sb-abcd-settings')).toBe(false)
    expect(globMatch('a.b', 'a.b')).toBe(true)
    expect(globMatch('a.b', 'axb')).toBe(false)
    expect(globMatch('*', '')).toBe(true)
    expect(globMatch('exact', 'exact')).toBe(true)
    expect(globMatch('exact', 'exact2')).toBe(false)
    expect(globMatch('Key', 'key')).toBe(false)
    expect(globMatch('*-accesstoken-*', 'uid.tid-login.example-accesstoken-client-tid-scope')).toBe(true)
  })

  it('globMatch stays fast on patterns built to backtrack', () => {
    const started = performance.now()
    expect(globMatch(`${'*a'.repeat(50)}b`, 'a'.repeat(5_000))).toBe(false)
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('default matcher excludes well-known auth SDK stores and the sync metadata database', () => {
    const matcher = createExcludeMatcher()
    for (const key of [
      'firebase:authUser:key:[DEFAULT]',
      'sb-project-auth-token',
      '@@auth0spajs@@::client::audience::scope',
      'okta-token-storage',
      'CognitoIdentityServiceProvider.client.user.idToken',
      'msal.token.keys.client',
      'home-login.example-refreshtoken-client--',
      'oidc.user:https://issuer.example:client',
    ]) {
      expect(matcher.localStorageKey(key), key).toBe(true)
    }
    expect(matcher.localStorageKey('sample:note')).toBe(false)
    expect(matcher.database('firebaseLocalStorageDb')).toBe(true)
    expect(matcher.database(SYNC_META_DB)).toBe(true)
    expect(matcher.localStorageKey(SYNC_META_DB)).toBe(true)
    expect(matcher.database('sample-app')).toBe(false)
  })

  it('identities of a device and older sign-in tokens are excluded too', () => {
    const matcher = createExcludeMatcher()
    expect(matcher.localStorageKey('supabase.auth.token')).toBe(true)
    expect(matcher.database('firebase-installations-database')).toBe(true)
    expect(matcher.database('firebase-messaging-database')).toBe(true)
  })

  it('page patterns add to the defaults', () => {
    const matcher = createExcludeMatcher({ localStorage: ['secret:*'], indexedDB: ['cache-*'] })
    expect(matcher.localStorageKey('secret:api-key')).toBe(true)
    expect(matcher.localStorageKey('msal.account.keys')).toBe(true)
    expect(matcher.localStorageKey('public:x')).toBe(false)
    expect(matcher.database('cache-v1')).toBe(true)
    expect(matcher.database('firebaseLocalStorageDb')).toBe(true)
  })

  it('names count the same in either Unicode form, on the list and in the storage', () => {
    const [short, long] = ['khoá *'.normalize('NFC'), 'khoá *'.normalize('NFD')]
    expect(short).not.toBe(long)
    for (const pattern of [short, long]) {
      const matcher = createExcludeMatcher({ localStorage: [pattern], indexedDB: [pattern] })
      for (const name of [short, long].map((p) => p.replaceAll('*', 'số 1'))) {
        expect([matcher.localStorageKey(name), matcher.database(name)]).toEqual([true, true])
      }
      expect(matcher.localStorageKey('khoa số 1')).toBe(false)
    }
  })

  it('parseExcludeAttribute: missing means no extra patterns, valid JSON is copied', () => {
    expect(parseExcludeAttribute(null)).toEqual({ localStorage: [], indexedDB: [] })
    expect(parseExcludeAttribute('{}')).toEqual({ localStorage: [], indexedDB: [] })
    expect(parseExcludeAttribute('{"localStorage":["a:*"],"indexedDB":["db"]}')).toEqual({
      localStorage: ['a:*'],
      indexedDB: ['db'],
    })
  })

  it('parseExcludeAttribute takes what prepare-site writes, up to the limits of page.json', () => {
    const longest = Array.from({ length: SYNC_EXCLUDE_MAX_PATTERNS }, () => '"ữ"'.padEnd(200, '&'))
    expect(longest[0]).toHaveLength(SYNC_EXCLUDE_MAX_PATTERN_LENGTH)
    for (const exclude of [
      { localStorage: longest, indexedDB: longest },
      { localStorage: ['nháp:*'], indexedDB: [] },
    ]) {
      const value = syncExcludeAttribute(exclude).slice(' data-sync-exclude="'.length, -1)
      expect(parseExcludeAttribute(value.replaceAll('&quot;', '"'))).toEqual(exclude)
    }
  })

  it('parseExcludeAttribute rejects anything outside the contract', () => {
    for (const bad of [
      '',
      'not json',
      '[]',
      'null',
      '"a"',
      '5',
      '{"localStorage":"a"}',
      '{"localStorage":null}',
      '{"localStorage":[1]}',
      '{"localStorage":[""]}',
      '{"other":[]}',
      JSON.stringify({ localStorage: Array.from({ length: SYNC_EXCLUDE_MAX_PATTERNS + 1 }, (_, i) => `k${i}`) }),
      JSON.stringify({ indexedDB: ['x'.repeat(SYNC_EXCLUDE_MAX_PATTERN_LENGTH + 1)] }),
    ]) {
      expect(parseExcludeAttribute(bad), bad.slice(0, 40)).toBeNull()
    }
  })
})
