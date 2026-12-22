import { describe, expect, it } from 'vitest'
import { hubGoPath, parseHubGoPath } from './hub-go.ts'

describe('hubGoPath', () => {
  it('leaves out the start of the page and escapes any other path', () => {
    expect(hubGoPath('cai-dat')).toBe('/go/cai-dat')
    expect(hubGoPath('cai-dat', '/')).toBe('/go/cai-dat')
    expect(hubGoPath('cai-dat', '/b%C3%A0i/1.html')).toBe('/go/cai-dat?to=%2Fb%25C3%25A0i%2F1.html')
  })
})

describe('parseHubGoPath', () => {
  it.each([
    ['/go/cai-dat', '/go/cai-dat'],
    [hubGoPath('cai-dat', '/b%C3%A0i/1.html'), hubGoPath('cai-dat', '/b%C3%A0i/1.html')],
    // Everything but the slug and a safe `to` is dropped.
    ['/go/cai-dat?to=%2Fa&x=1#top', '/go/cai-dat?to=%2Fa'],
    ['/go/cai-dat?to=https%3A%2F%2Fevil.test%2Fa', '/go/cai-dat'],
    ['/go/cai-dat?to=%2F%2Fevil.test', '/go/cai-dat'],
    ['/go/cai-dat?to=%2F__hub%2Fgrant', '/go/cai-dat'],
  ])('accepts %s', (value, expected) => {
    expect(parseHubGoPath(value)).toBe(expected)
  })

  it.each([
    undefined,
    42,
    ['/go/cai-dat'],
    '',
    '/',
    '/go',
    '/go/',
    '/go/cai-dat/',
    '/go/cai-dat/x',
    '/go/Cai_Dat',
    '/go/api',
    '/go/../api/me',
    '/go/..',
    '/go/%2e%2e/settings',
    '/go//evil.test',
    '/go/\\evil.test',
    '/login',
    '/settings',
    '//evil.test/go/cai-dat',
    'https://evil.test/go/cai-dat',
    'javascript:alert(1)',
    `/go/cai-dat?to=/${'a'.repeat(2000)}`,
  ])('refuses %j', (value) => {
    expect(parseHubGoPath(value)).toBeUndefined()
  })
})
