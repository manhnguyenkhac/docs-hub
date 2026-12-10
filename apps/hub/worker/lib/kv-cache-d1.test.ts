import { env } from 'cloudflare:workers'
import { createDb, eq, kvCache } from '@docs-hub/db'
import { describe, expect, it } from 'vitest'
import { describeKvCacheContract } from './kv-cache.contract.ts'
import type { KvCache } from './kv-cache.ts'
import { createD1KvCache } from './kv-cache-d1.ts'

// D1 is not rolled back between tests, so each contract run gets its own key prefix.
let run = 0
function namespaced(cache: KvCache, prefix: string): KvCache {
  return {
    get: (key) => cache.get(prefix + key),
    put: (key, value, expiresAt) => cache.put(prefix + key, value, expiresAt),
    delete: (key) => cache.delete(prefix + key),
  }
}

describeKvCacheContract('D1', (now) => namespaced(createD1KvCache(createDb(env.DB), { now }), `contract-${++run}:`))

describe('createD1KvCache', () => {
  const db = createDb(env.DB)

  it('stores expires_at as epoch milliseconds and NULL for no expiry', async () => {
    const cache = createD1KvCache(db)
    await cache.put('d1-raw:later', 'a', 1_700_000_123_456)
    await cache.put('d1-raw:never', 'b', null)
    const { results } = await env.DB.prepare(
      "SELECT key, value, expires_at FROM kv_cache WHERE key LIKE 'd1-raw:%' ORDER BY key",
    ).all<{ key: string; value: string; expires_at: number | null }>()
    expect(results).toEqual([
      { key: 'd1-raw:later', value: 'a', expires_at: 1_700_000_123_456 },
      { key: 'd1-raw:never', value: 'b', expires_at: null },
    ])
  })

  it('keeps one row per key when a value is replaced', async () => {
    const cache = createD1KvCache(db)
    await cache.put('d1-upsert', 'one', null)
    await cache.put('d1-upsert', 'two', Date.now() + 60_000)
    const rows = await db.select().from(kvCache).where(eq(kvCache.key, 'd1-upsert'))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.value).toBe('two')
  })

  it('reads with the real clock by default', async () => {
    const cache = createD1KvCache(db)
    await cache.put('d1-clock:past', 'old', Date.now() - 1)
    await cache.put('d1-clock:future', 'new', Date.now() + 60_000)
    expect(await cache.get('d1-clock:past')).toBeNull()
    expect(await cache.get('d1-clock:future')).toBe('new')
  })
})
