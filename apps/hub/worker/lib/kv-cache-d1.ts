import { type Db, eq, kvCache } from '@docs-hub/db'
import type { KvCache } from './kv-cache.ts'

/**
 * KvCache over the D1 `kv_cache` table (docs/ARCHITECTURE.md §5). Every call is one statement on the primary key, so
 * it fits the request CPU budget. Expired rows are hidden by `get` and replaced by the next `put`; nothing deletes
 * them on read, so a read never costs a write. Values are stored as given: callers must seal secrets first (the GitHub
 * App client does, D-44).
 */
export function createD1KvCache(db: Db, options: { now?: () => number } = {}): KvCache {
  const now = options.now ?? (() => Date.now())
  return {
    async get(key) {
      const [row] = await db
        .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
        .from(kvCache)
        .where(eq(kvCache.key, key))
      if (!row) return null
      if (row.expiresAt !== null && now() >= row.expiresAt.getTime()) return null
      return row.value
    },
    async put(key, value, expiresAt) {
      const expires = expiresAt === null ? null : new Date(expiresAt)
      await db
        .insert(kvCache)
        .values({ key, value, expiresAt: expires })
        .onConflictDoUpdate({ target: kvCache.key, set: { value, expiresAt: expires } })
    },
    async delete(key) {
      await db.delete(kvCache).where(eq(kvCache.key, key))
    },
  }
}
