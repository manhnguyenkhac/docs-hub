// Device-local sync metadata, kept in its own IndexedDB database outside the app's storage.
import { SYNC_DEVICE_ID_PATTERN, SYNC_META_DB } from '../sync-protocol'

export interface SyncMeta {
  deviceId: string
  /** Last snapshot this device uploaded successfully. */
  lastPushed: { checksum: string; id: number } | null
  /** Id of the snapshot this device's data is based on (last pushed or restored). */
  baseVersion: number | null
}

export interface MetaStore {
  load(): Promise<SyncMeta>
  save(patch: Partial<SyncMeta>): Promise<void>
}

const STORE = 'meta'
const KEY = 'state'

/** Strict check of the stored metadata; anything else (page code can write this database too) is replaced. */
export function isSyncMeta(value: unknown): value is SyncMeta {
  if (typeof value !== 'object' || value === null) return false
  const meta = value as Record<string, unknown>
  const last = meta.lastPushed as Record<string, unknown> | null | undefined
  return (
    typeof meta.deviceId === 'string' &&
    SYNC_DEVICE_ID_PATTERN.test(meta.deviceId) &&
    (last === null ||
      (typeof last === 'object' &&
        typeof last?.checksum === 'string' &&
        Number.isSafeInteger(last.id) &&
        (last.id as number) > 0)) &&
    (meta.baseVersion === null || (Number.isSafeInteger(meta.baseVersion) && (meta.baseVersion as number) > 0))
  )
}

export function createMetaStore(factory: IDBFactory, name = SYNC_META_DB): MetaStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE)
      }
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => db.close()
        resolve(db)
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error('sync metadata database is blocked'))
    })

  const run = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode)
        const request = fn(tx.objectStore(STORE))
        tx.oncomplete = () => resolve(request.result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }

  const read = async (): Promise<SyncMeta | null> => {
    const value = await run('readonly', (store) => store.get(KEY))
    return isSyncMeta(value) ? value : null
  }

  const write = (meta: SyncMeta) => run('readwrite', (store) => store.put(meta, KEY))

  return {
    async load() {
      const existing = await read()
      if (existing) return existing
      const fresh: SyncMeta = { deviceId: crypto.randomUUID(), lastPushed: null, baseVersion: null }
      await write(fresh)
      return fresh
    },
    async save(patch) {
      const current = (await read()) ?? { deviceId: crypto.randomUUID(), lastPushed: null, baseVersion: null }
      await write({ ...current, ...patch })
    },
  }
}
