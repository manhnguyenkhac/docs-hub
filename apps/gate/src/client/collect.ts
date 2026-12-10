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

function copyKeyPath(keyPath: string | string[] | null): string | string[] | null {
  return Array.isArray(keyPath) ? [...keyPath] : keyPath
}

/** Opens an existing database without upgrading it; resolves null when it no longer exists. */
function openExisting(factory: IDBFactory, name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest
    try {
      request = factory.open(name)
    } catch {
      resolve(null)
      return
    }
    request.onupgradeneeded = () => {
      // The database vanished since databases() listed it: never create it.
      request.transaction?.abort()
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
}

async function readStore(store: IDBObjectStore, ctx: EncodeContext): Promise<StoreDump> {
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
  return {
    name: store.name,
    keyPath: copyKeyPath(store.keyPath),
    autoIncrement: store.autoIncrement,
    indexes,
    records,
  }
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

export async function readIndexedDB(
  factory: IDBFactory,
  ctx: EncodeContext,
  exclude: ExcludeMatcher = DEFAULT_EXCLUDE,
): Promise<DatabaseDump[]> {
  if (typeof factory.databases !== 'function') return []
  const infos = await factory.databases()
  const names = infos
    .map((info) => info.name)
    .filter((name): name is string => typeof name === 'string' && !exclude.database(name))
    .sort()
  const dumps: DatabaseDump[] = []
  for (const name of names) {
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
  let localStorageEntries: [string, string][] = []
  try {
    localStorageEntries = readLocalStorage(win.localStorage, exclude)
  } catch {
    // localStorage can be blocked by the browser; IndexedDB may still work.
  }
  const indexedDB = await readIndexedDB(win.indexedDB, ctx, exclude)
  await finishEncoding(ctx)
  return {
    payload: { v: 1, localStorage: localStorageEntries, indexedDB },
    fingerprint: JSON.stringify(localStorageEntries),
  }
}
