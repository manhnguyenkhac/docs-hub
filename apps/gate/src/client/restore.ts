// Replaces the app's storage with a snapshot (docs/ARCHITECTURE.md §4.6). It never runs next to the app: the page
// reloads with RESTORE_FLAG set, sync.js skips the document before the app's first script, writes, and reloads again.
// So the app cannot write old data over the new one, and its open connections cannot block a database.
import type { DatabaseDump, SnapshotPayload, StoreDump } from '../sync-protocol'
import { SYNC_META_DB } from '../sync-protocol'
import { decodeValue } from './codec'
import { databaseNames, openExisting, readLocalStorage, storeSchema } from './collect'
import type { ExcludeMatcher } from './exclude'
import { MAX_RESTORE_TRIES, type MetaStore, type PendingRestore, type StoredPayload, UNKNOWN_DATA } from './meta'
import { joinChunks, NOTHING, parsePayload, sha256Hex } from './payload'

/** localStorage key that tells sync.js, before the app runs and in every tab, that a restore is not finished. */
export const RESTORE_FLAG = SYNC_META_DB
/** Values of the flag; all as long as the first, so that changing it never needs room that is not there. */
export const RESTORE_PENDING = '1'
/** The owner gave up on the restore for now: the next page load runs the app without sync.js. */
export const OPEN_WITHOUT_SYNC = '2'
/** That has happened. What the owner changed there is in the same storage as the unfinished restore. */
export const OPENED_WITHOUT_SYNC = '3'

/** After a restore: another tab may have given up on it meanwhile, and that choice stays for the page load it is for. */
export function clearRestoreFlag(storage: Storage): void {
  if (storage.getItem(RESTORE_FLAG) === RESTORE_PENDING) storage.removeItem(RESTORE_FLAG)
}

/**
 * Keeps a snapshot from being read while a restore writes, across tabs. The browser frees the lock when a tab goes
 * away; what a killed restore leaves behind is covered by the pending restore record.
 */
export function withStorageLock<T>(nav: Navigator, mode: LockMode, work: () => Promise<T>): Promise<T> {
  return nav.locks ? nav.locks.request(SYNC_META_DB, { mode }, work) : work()
}

function settled(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('the transaction was aborted'))
  })
}

function putRecords(store: IDBObjectStore, dump: StoreDump): void {
  for (const [key, value] of dump.records) {
    if (dump.keyPath === null) store.put(decodeValue(value), decodeValue(key) as IDBValidKey)
    else store.put(decodeValue(value))
  }
}

/** Same stores, key paths and indexes. Browsers list both by name, so a different order is no case of its own. */
function sameSchema(tx: IDBTransaction, dump: DatabaseDump): boolean {
  const current = Array.from(tx.objectStoreNames, (name) => storeSchema(tx.objectStore(name)))
  return JSON.stringify(current) === JSON.stringify(dump.stores.map(({ records: _, ...schema }) => schema))
}

/** Replaces only the records, in one transaction: no other tab can block it. False when the schema is different. */
async function replaceRecords(factory: IDBFactory, dump: DatabaseDump): Promise<boolean> {
  const db = await openExisting(factory, dump.name)
  if (!db) return false
  try {
    if (db.version !== dump.version || db.objectStoreNames.length === 0) return false
    const tx = db.transaction(Array.from(db.objectStoreNames), 'readwrite')
    const done = settled(tx)
    if (!sameSchema(tx, dump)) {
      // Nothing was written: let the empty transaction finish.
      await done
      return false
    }
    try {
      for (const store of dump.stores) {
        tx.objectStore(store.name).clear()
        putRecords(tx.objectStore(store.name), store)
      }
    } catch (error) {
      tx.abort()
      await done.catch(() => {})
      throw error
    }
    await done
    return true
  } finally {
    db.close()
  }
}

/**
 * Waits as long as another tab keeps the database open. The request cannot be taken back, not even by closing this page:
 * the database would be gone later, when that tab closes, so nothing but the restored data may follow it.
 */
function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

function createDatabase(factory: IDBFactory, dump: DatabaseDump): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open(dump.name, dump.version)
    request.onupgradeneeded = () => {
      try {
        for (const stored of dump.stores) {
          const { keyPath, autoIncrement } = stored
          const store = request.result.createObjectStore(stored.name, { keyPath, autoIncrement })
          for (const { name, keyPath, unique, multiEntry } of stored.indexes) {
            store.createIndex(name, keyPath, { unique, multiEntry })
          }
          putRecords(store, stored)
        }
      } catch (error) {
        reject(error)
        request.transaction?.abort()
      }
    }
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
    request.onerror = () => reject(request.error)
  })
}

/** Makes localStorage and IndexedDB equal to the payload. Excluded storage is neither read, written nor deleted. */
export async function writePayload(win: Window, payload: SnapshotPayload, exclude: ExcludeMatcher): Promise<void> {
  const dumps = new Map(payload.indexedDB.filter((d) => !exclude.database(d.name)).map((d) => [d.name, d]))
  for (const name of await databaseNames(win.indexedDB, exclude)) {
    const dump = dumps.get(name)
    if (dump && (await replaceRecords(win.indexedDB, dump))) dumps.delete(name)
    else await deleteDatabase(win.indexedDB, name)
  }
  for (const dump of dumps.values()) await createDatabase(win.indexedDB, dump)

  const storage = win.localStorage
  for (const [key] of readLocalStorage(storage, exclude)) storage.removeItem(key)
  for (const [key, value] of payload.localStorage) if (!exclude.localStorageKey(key)) storage.setItem(key, value)
}

async function readStored(stored: StoredPayload): Promise<SnapshotPayload> {
  const bytes = joinChunks(stored.chunks)
  if ((await sha256Hex(bytes)) !== stored.checksum) throw new Error('the stored snapshot is damaged')
  return parsePayload(bytes)
}

export interface RestoreStorage {
  /**
   * `isErase`: the owner has deleted what is here from before the page was reset. What the page's own list keeps out of
   * snapshots is the earlier page's too, so only the defaults are left alone.
   */
  write(payload: SnapshotPayload, isErase?: boolean): Promise<void>
  /** Checksum of the data as it is now. */
  checksum(): Promise<string>
}

type RestoreStore = Pick<MetaStore, 'load' | 'pendingRestore' | 'markRestore' | 'finishRestore'>

/** Gives up a restore that has not written anything; the page load that follows decides again. Returns the tries. */
export async function dropRestore(store: RestoreStore, { conflict, tries = 0 }: PendingRestore): Promise<number> {
  await store.finishRestore({ restored: { ok: false, conflict, tries: tries + 1 } })
  return tries + 1
}

/**
 * Whether the data is no longer what the decision was made about: changed in another window, by a worker or through a
 * method the app had kept from before sync.js. Without `previous` there was only what the app had created so far, and
 * the reload may have interrupted it: then only a change by the user counts.
 */
async function hasChanged(store: RestoreStore, { previous }: PendingRestore, storage: RestoreStorage) {
  if (!previous) {
    const { fresh, changedAt } = await store.load()
    return !fresh || changedAt !== null
  }
  // What cannot be read cannot be compared either.
  return (await storage.checksum().catch(() => null)) !== previous.checksum
}

/**
 * Finishes the pending restore, from the start however far an earlier page load got. When the snapshot cannot be
 * written, the device's own data is put back. Rejects when neither works: the pending restore stays, so nothing is
 * pushed and the next page load tries again. Returns how many restores in a row came to nothing, so far; the page that
 * follows restores again below MAX_RESTORE_TRIES.
 */
export async function finishPendingRestore(store: RestoreStore, storage: RestoreStorage): Promise<number> {
  const pending = await store.pendingRestore()
  // Another tab finished it while this one waited for the lock.
  if (!pending) return 0
  const { id, createdAt, conflict, next, previous, reset, phase } = pending
  // The owner has used the page without sync since: the next normal page load settles it (sync.ts settleRestore).
  if (phase === 'given-up') return 0
  if (!phase) {
    if (await hasChanged(store, pending, storage)) return dropRestore(store, pending)
    await store.markRestore('writing')
  }
  try {
    await storage.write(await readStored(next), reset !== undefined)
  } catch (error) {
    console.warn('[docs-hub sync] restore failed, putting the old data back', error)
    await storage.write(previous ? await readStored(previous) : NOTHING)
    await store.finishRestore({ restored: { ok: false, conflict } })
    return MAX_RESTORE_TRIES
  }
  if (reset !== undefined) {
    await store.finishRestore({ ...UNKNOWN_DATA, reset })
    return 0
  }
  await store.finishRestore({
    lastPushed: { checksum: next.checksum, id },
    baseVersion: id,
    baseCreatedAt: createdAt,
    changedAt: null,
    restored: { ok: true, conflict },
  })
  return MAX_RESTORE_TRIES
}
