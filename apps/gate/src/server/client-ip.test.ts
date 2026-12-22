import { describe, expect, it } from 'vitest'
import { clientIpHash, clientNetwork } from './client-ip.ts'

describe('clientNetwork', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::9', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:1:2::', '2001:db8:1:2::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::', '0:0:0:0::/64'],
  ])('%s → %s', (ip, network) => {
    expect(clientNetwork(ip)).toBe(network)
  })
})

describe('clientIpHash', () => {
  const from = (ip: string | null, secret = 'test-only-cookie-secret-0123456789abcdef') =>
    clientIpHash(
      secret,
      new Request('https://trang-mau.pages.test/', ip ? { headers: { 'CF-Connecting-IP': ip } } : {}),
    )

  it('is a keyed hash that is stable per network', async () => {
    const hash = await from('203.0.113.7')
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await from('203.0.113.7')).toBe(hash)
    expect(await from('203.0.113.8')).not.toBe(hash)
    expect(await from('203.0.113.7', 'another-test-secret-0123456789abcdefgh')).not.toBe(hash)
    expect(await from('2001:db8::1')).toBe(await from('2001:db8::2'))
  })

  it('puts requests without an address in one group', async () => {
    expect(await from(null)).toBe(await from(null))
  })
})
