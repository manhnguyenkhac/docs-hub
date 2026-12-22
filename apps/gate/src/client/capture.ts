// Patches the storage write methods so sync.js learns about changes (docs/ARCHITECTURE.md §4.6).
import { SYNC_META_DB } from '../sync-protocol'

export interface CaptureTargets {
  storageProto: Storage
  localStorage: Storage | null
  objectStoreProto: IDBObjectStore
  cursorProto: IDBCursor
  factoryProto: IDBFactory
  databaseProto: IDBDatabase
}

const PATCHED = Symbol.for('docs-hub.sync.patched')

type AnyMethod = (this: unknown, ...args: unknown[]) => unknown

export function captureTargetsOf(win: Window & typeof globalThis): CaptureTargets {
  let localStorage: Storage | null = null
  try {
    localStorage = win.localStorage
  } catch {
    // Blocked storage: only IndexedDB is captured.
  }
  return {
    storageProto: win.Storage.prototype,
    localStorage,
    objectStoreProto: win.IDBObjectStore.prototype,
    cursorProto: win.IDBCursor.prototype,
    factoryProto: win.IDBFactory.prototype,
    databaseProto: win.IDBDatabase.prototype,
  }
}

function dbNameOfStore(store: unknown): string | undefined {
  try {
    return (store as IDBObjectStore).transaction.db.name
  } catch {
    return undefined
  }
}

function dbNameOfCursor(cursor: unknown): string | undefined {
  try {
    const source = (cursor as IDBCursor).source
    const store = 'objectStore' in source ? source.objectStore : source
    return dbNameOfStore(store)
  } catch {
    return undefined
  }
}

/** Counts the records of the cursor's store instead of writing: a request like the one the app expects, but harmless. */
const countOfCursor = (cursor: unknown) => ((cursor as IDBCursor).source as IDBObjectStore | IDBIndex).count()
const countOfStore = (store: unknown) => (store as IDBObjectStore).count()

/**
 * Wraps the write methods; onChange runs after every successful write. While `isFrozen()`, writes to the app's data do
 * nothing: the page is being replaced, and a timer of the app must not change what the next page load compares.
 * Returns an uninstall function that restores only the methods that are still our wrappers.
 */
export function installCapture(
  t: CaptureTargets,
  onChange: () => void,
  ignoreDb = SYNC_META_DB,
  isFrozen = () => false,
): () => void {
  const restorers: (() => void)[] = []

  const notify = () => {
    try {
      onChange()
    } catch {
      // Never break the app's write because of sync.
    }
  }

  const wrap = (
    target: object,
    name: string,
    shouldRecord: (self: unknown, args: unknown[]) => boolean,
    whenFrozen?: (self: unknown) => unknown,
  ) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, name)
    const original = descriptor?.value as AnyMethod | undefined
    if (!descriptor || typeof original !== 'function' || PATCHED in original) return
    const wrapper = function (this: unknown, ...args: unknown[]) {
      if (whenFrozen && isFrozen() && shouldRecord(this, args)) return whenFrozen(this)
      const result = original.apply(this, args)
      if (shouldRecord(this, args)) notify()
      return result
    }
    Object.defineProperty(wrapper, 'name', { value: original.name })
    Object.defineProperty(wrapper, 'length', { value: original.length })
    Object.defineProperty(wrapper, PATCHED, { value: true })
    Object.defineProperty(target, name, { ...descriptor, value: wrapper })
    restorers.push(() => {
      if (Object.getOwnPropertyDescriptor(target, name)?.value === wrapper) {
        Object.defineProperty(target, name, descriptor)
      }
    })
  }

  const isLocalStorage = (self: unknown) => t.localStorage !== null && self === t.localStorage
  for (const name of ['setItem', 'removeItem', 'clear']) wrap(t.storageProto, name, isLocalStorage, () => undefined)

  const storeIsTracked = (self: unknown) => dbNameOfStore(self) !== ignoreDb
  for (const name of ['put', 'add', 'delete', 'clear']) wrap(t.objectStoreProto, name, storeIsTracked, countOfStore)
  for (const name of ['createIndex', 'deleteIndex']) wrap(t.objectStoreProto, name, storeIsTracked)

  const cursorIsTracked = (self: unknown) => dbNameOfCursor(self) !== ignoreDb
  for (const name of ['update', 'delete']) wrap(t.cursorProto, name, cursorIsTracked, countOfCursor)

  const databaseIsTracked = (self: unknown) => (self as IDBDatabase).name !== ignoreDb
  for (const name of ['createObjectStore', 'deleteObjectStore']) wrap(t.databaseProto, name, databaseIsTracked)

  wrap(t.factoryProto, 'deleteDatabase', (_self, args) => args[0] !== ignoreDb)

  return () => {
    for (const restore of restorers.splice(0)) restore()
  }
}
