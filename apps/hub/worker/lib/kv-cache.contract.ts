import { beforeEach, describe, expect, it } from 'vitest'
import type { KvCache } from './kv-cache.ts'

/**
 * Shared behaviour every KvCache implementation must have. The memory cache runs it in
 * kv-cache.test.ts; the D1 adapter runs it against the local `kv_cache` table.
 * Clock values are whole seconds so a seconds-precision column passes too.
 */
export function describeKvCacheContract(name: string, makeCache: (now: () => number) => KvCache | Promise<KvCache>) {
  describe(`KvCache contract: ${name}`, () => {
    let clock = 0
    let cache: KvCache
    const now = () => clock

    beforeEach(async () => {
      clock = 1_700_000_000_000
      cache = await makeCache(now)
    })

    it('returns null for a missing key', async () => {
      expect(await cache.get('missing')).toBeNull()
    })

    it('returns the stored value before it expires', async () => {
      await cache.put('a', 'one', clock + 60_000)
      expect(await cache.get('a')).toBe('one')
    })

    it('returns null once expiresAt is reached', async () => {
      const expiresAt = clock + 60_000
      await cache.put('a', 'one', expiresAt)
      clock = expiresAt - 1_000
      expect(await cache.get('a')).toBe('one')
      clock = expiresAt
      expect(await cache.get('a')).toBeNull()
    })

    it('keeps an entry with a null expiry forever', async () => {
      await cache.put('pointer', 'cursor-1', null)
      clock += 10 * 365 * 24 * 3_600_000
      expect(await cache.get('pointer')).toBe('cursor-1')
    })

    it('put replaces the value and the expiry of an existing key', async () => {
      await cache.put('a', 'one', clock + 60_000)
      await cache.put('a', 'two', clock + 120_000)
      clock += 90_000
      expect(await cache.get('a')).toBe('two')
      await cache.put('a', 'three', null)
      clock += 3_600_000
      expect(await cache.get('a')).toBe('three')
      await cache.put('a', 'four', clock + 1_000)
      clock += 1_000
      expect(await cache.get('a')).toBeNull()
    })

    it('delete removes a key and ignores missing keys', async () => {
      await cache.put('a', 'one', clock + 60_000)
      await cache.delete('a')
      await cache.delete('never-set')
      expect(await cache.get('a')).toBeNull()
    })

    it('keeps keys independent', async () => {
      await cache.put('a', 'one', clock + 60_000)
      await cache.put('b', 'two', clock + 120_000)
      await cache.delete('a')
      expect(await cache.get('a')).toBeNull()
      expect(await cache.get('b')).toBe('two')
    })
  })
}
