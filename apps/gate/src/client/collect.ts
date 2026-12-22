// Reads the page's localStorage and every IndexedDB database into a snapshot payload, minus excluded storage.
import type { DatabaseDump, EncodedValue, IndexDump, SnapshotPayload, StoreDump } from '../sync-protocol'
import { type EncodeContext, encodeValue, finishEncoding } from './codec'
import { createExcludeMatcher, type ExcludeMatcher } from './exclude'

const DEFAULT_EXCLUDE = createExcludeMatcher()

const BATCH = 500

export function readLocalStorage(storage: Storage, exclude: ExcludeMatcher = DEFAULT_EXCLUDE): [string, string][] {
  const entries: [string, string][] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key === null || exclude.localStorageKey(key)) continue
    entries.push([key, storage.getItem(key) ?? ''])
  }
  return entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

/** Cheap change check for writes that bypass the patched methods (e.g. `localStorage.foo = 'x'`). */
export function localStorageFingerprint(storage: Storage, exclude: ExcludeMatcher = DEFAULT_EXCLUDE): string {
  return JSON.stringify(readLocalStorage(storage, exclude))
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function copyKeyPath(keyPath: string | string[] | null): string | string[] | null {
  return Array.isArray(keyPath) ? [...keyPath] : keyPath
}

/**
 * Opens an existing database without upgrading it; resolves null when it no longer exists. Any other failure rejects:
 * a snapshot that silently lacks a database would delete it on every device that restores it.
 */
export function openExisting(factory: IDBFactory, name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name)
    let vanished = false
    request.onupgradeneeded = () => {
      // The database vanished since databases() listed it: never create it.
      vanished = true
      request.transaction?.abort()
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => (vanished ? resolve(null) : reject(request.error))
  })
}

/** Everything that defines a store except its records. */
export function storeSchema(store: IDBObjectStore): Omit<StoreDump, 'records'> {
  const indexes: IndexDump[] = []
  for (const indexName of Array.from(store.indexNames)) {
    const index = store.index(indexName)
    indexes.push({
      name: index.name,
      keyPath: copyKeyPath(index.keyPath) ?? '',
      unique: index.unique,
      multiEntry: index.multiEntry,
    })
  }
  return { name: store.name, keyPath: copyKeyPath(store.keyPath), autoIncrement: store.autoIncrement, indexes }
}

async function readStore(store: IDBObjectStore, ctx: EncodeContext): Promise<StoreDump> {
  const schema = storeSchema(store)
  const records: [EncodedValue, EncodedValue][] = []
  let range: IDBKeyRange | null = null
  for (;;) {
    const keysRequest = store.getAllKeys(range, BATCH)
    const valuesRequest = store.getAll(range, BATCH)
    const [keys, values] = await Promise.all([requestResult(keysRequest), requestResult(valuesRequest)])
    // Encode while the transaction is still active; Blob bytes are read after it (finishEncoding).
    for (let i = 0; i < keys.length; i++) records.push([encodeValue(keys[i], ctx), encodeValue(values[i], ctx)])
    if (keys.length < BATCH) break
    range = IDBKeyRange.lowerBound(keys[keys.length - 1], true)
  }
  return { ...schema, records }
}

async function readDatabase(factory: IDBFactory, name: string, ctx: EncodeContext): Promise<DatabaseDump | null> {
  const db = await openExisting(factory, name)
  if (!db) return null
  db.onversionchange = () => db.close()
  try {
    const storeNames = Array.from(db.objectStoreNames)
    const stores: StoreDump[] = []
    if (storeNames.length > 0) {
      const tx = db.transaction(storeNames, 'readonly')
      for (const storeName of storeNames) stores.push(await readStore(tx.objectStore(storeName), ctx))
    }
    return { name: db.name, version: db.version, stores }
  } finally {
    db.close()
  }
}

/** Names of the app's databases, sorted, without the excluded ones. */
export async function databaseNames(factory: IDBFactory, exclude: ExcludeMatcher): Promise<string[]> {
  const infos = await factory.databases()
  return infos
    .map((info) => info.name)
    .filter((name): name is string => typeof name === 'string' && !exclude.database(name))
    .sort()
}

export async function readIndexedDB(
  factory: IDBFactory,
  ctx: EncodeContext,
  exclude: ExcludeMatcher = DEFAULT_EXCLUDE,
): Promise<DatabaseDump[]> {
  const dumps: DatabaseDump[] = []
  for (const name of await databaseNames(factory, exclude)) {
    const dump = await readDatabase(factory, name, ctx)
    if (dump) dumps.push(dump)
  }
  return dumps
}

export async function collectSnapshot(
  win: Window,
  ctx: EncodeContext,
  exclude: ExcludeMatcher = DEFAULT_EXCLUDE,
): Promise<{ payload: SnapshotPayload; fingerprint: string }> {
  // Throws when the browser blocks localStorage: a snapshot without it would empty it on the other devices.
  const localStorageEntries = readLocalStorage(win.localStorage, exclude)
  const indexedDB = await readIndexedDB(win.indexedDB, ctx, exclude)
  await finishEncoding(ctx)
  return {
    payload: { v: 1, localStorage: localStorageEntries, indexedDB },
    fingerprint: JSON.stringify(localStorageEntries),
  }
}
