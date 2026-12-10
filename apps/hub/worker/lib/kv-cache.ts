/**
 * Small key-value cache with expiry. In production it is backed by the D1 `kv_cache` table
 * (`createD1KvCache` in kv-cache-d1.ts, docs/ARCHITECTURE.md §5); tests and isolate-local use
 * take the in-memory implementation.
 *
 * `expiresAt` is a Unix epoch in milliseconds; `null` means the entry never expires.
 * `get` returns null when the key is missing or `now() >= expiresAt`.
 */
export interface KvCache {
  get(key: string): Promise<string | null>
  put(key: string, value: string, expiresAt: number | null): Promise<void>
  delete(key: string): Promise<void>
}

interface MemoryEntry {
  value: string
  expiresAt: number | null
}

export function createMemoryKvCache(options: { now?: () => number } = {}): KvCache {
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, MemoryEntry>()
  return {
    async get(key) {
      const entry = entries.get(key)
      if (!entry) return null
      if (entry.expiresAt !== null && now() >= entry.expiresAt) {
        entries.delete(key)
        return null
      }
      return entry.value
    },
    async put(key, value, expiresAt) {
      entries.set(key, { value, expiresAt })
    },
    async delete(key) {
      entries.delete(key)
    },
  }
}
