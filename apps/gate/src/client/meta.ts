// Device-local sync metadata, kept in its own IndexedDB database outside the app's storage.
import { SYNC_DEVICE_ID_PATTERN, SYNC_META_DB } from '../sync-protocol'
import { isRecord } from './codec'

export interface SyncMeta {
  deviceId: string
  /** Last snapshot this device uploaded or restored successfully. */
  lastPushed: { checksum: string; id: number } | null
  /** Id of the snapshot this device's data is based on (last pushed or restored). */
  baseVersion: number | null
  /** `createdAt` of that snapshot: a later change always gets a later time, whatever the clocks say. 0: never synced. */
  baseCreatedAt: number
  /** When the user last changed data that no finished upload covers yet; null when there is nothing to send. */
  changedAt: number | null
  /** The gate's clock minus this device's clock, milliseconds. */
  clockSkew: number
  /**
   * The app had no data on this device when sync.js first ran, and no user has written any since as far as sync.js can
   * know. Only means something before the first sync.
   */
  fresh: boolean
  /** Like `fresh`, but stays true when the user writes something: all the data was made here, since sync.js first ran. */
  startedEmpty: boolean
  /**
   * A restore was given up and the page opened without sync: nobody can say for which page this data was made, so it
   * counts as from before any reset. Missing in records written before it existed.
   */
  gaveUp?: boolean
  /** `reset` of the last state for which it is settled whose data this is (SyncStateResponse.reset). */
  reset: number
  /** Left by a restore for the page load that follows it, which reports it and never restores again. */
  restored: RestoreReport | null
}

/** `ok: false`: the snapshot could not be written and the device's own data was put back. */
export interface RestoreReport {
  ok: boolean
  conflict: boolean
  /** Nothing was written, because the data had changed in between: how often in a row. It may be tried again. */
  tries?: number
}

/** After so many restores in a row that came to nothing the page stays as it is until it is opened again. */
export const MAX_RESTORE_TRIES = 3

/** Nothing is known about where the data comes from. */
export const UNKNOWN_DATA = {
  lastPushed: null,
  baseVersion: null,
  baseCreatedAt: 0,
  changedAt: null,
  fresh: false,
  startedEmpty: false,
  gaveUp: false,
  restored: null,
} satisfies Partial<SyncMeta>

/** A snapshot as verified bytes, with what is needed to verify them again. */
export interface StoredPayload {
  checksum: string
  chunks: Uint8Array[]
}

/**
 * How far a restore got, saved before the step it names. No phase: nothing of the app's data has been touched yet.
 * 'writing': it may be half old, half new. 'resumed': the same, and the page has already reloaded once by itself
 * because the flag that announces the restore was missing. 'given-up': the owner chose to open the page without sync;
 * what he changes there must not be written over.
 */
export type RestorePhase = 'writing' | 'resumed' | 'given-up'

/**
 * A restore that was decided but is not finished. While this record exists nothing is pushed. Once it has a phase, only
 * writing it from the start again makes the app's storage whole.
 */
export interface PendingRestore {
  id: number
  createdAt: number
  /** Both sides had changed (for the notice). */
  conflict: boolean
  next: StoredPayload
  /** This device's data before the restore, put back when `next` cannot be written; null when it had none. */
  previous: StoredPayload | null
  /** RestoreReport.tries before this restore. */
  tries?: number
  /**
   * The owner does not want the data from before the page was reset: `next` is empty, and this is the `reset` that is
   * settled with it.
   */
  reset?: number
  /** Kept in a record of its own: the rest can be 40 MB. */
  phase?: RestorePhase
}

export interface MetaStore {
  load(): Promise<SyncMeta>
  /** Changes the stored metadata in one transaction, so another tab of the page never loses an update. */
  update(change: (meta: SyncMeta) => Partial<SyncMeta>): Promise<void>
  pendingRestore(): Promise<PendingRestore | null>
  /** Durable before it resolves. */
  stageRestore(restore: PendingRestore): Promise<void>
  /** Durable before it resolves. */
  markRestore(phase: RestorePhase): Promise<void>
  /** Removes the pending restore and applies the change in one transaction. */
  finishRestore(change: Partial<SyncMeta>): Promise<void>
}

const STORE = 'meta'
const KEY = 'state'
const RESTORE_KEY = 'restore'
const PHASE_KEY = 'phase'

const isId = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0

/** Strict check of the stored metadata; anything else (page code can write this database too) is replaced. */
export function isSyncMeta(value: unknown): value is SyncMeta {
  if (!isRecord(value)) return false
  const { lastPushed, restored } = value
  return (
    typeof value.deviceId === 'string' &&
    SYNC_DEVICE_ID_PATTERN.test(value.deviceId) &&
    (lastPushed === null || (isRecord(lastPushed) && typeof lastPushed.checksum === 'string' && isId(lastPushed.id))) &&
    (value.baseVersion === null || isId(value.baseVersion)) &&
    Number.isFinite(value.baseCreatedAt) &&
    (value.changedAt === null || Number.isFinite(value.changedAt)) &&
    Number.isFinite(value.clockSkew) &&
    typeof value.fresh === 'boolean' &&
    typeof value.startedEmpty === 'boolean' &&
    (value.gaveUp === undefined || typeof value.gaveUp === 'boolean') &&
    Number.isSafeInteger(value.reset) &&
    (restored === null ||
      (isRecord(restored) &&
        typeof restored.ok === 'boolean' &&
        typeof restored.conflict === 'boolean' &&
        (restored.tries === undefined || Number.isSafeInteger(restored.tries))))
  )
}

/** Only what makes it a restore at all; damage to its content is caught by the checksums when it is written. */
export function isPendingRestore(value: unknown): value is PendingRestore {
  return isRecord(value) && isId(value.id) && isRecord(value.next)
}

export function newSyncMeta(): SyncMeta {
  return {
    deviceId: crypto.randomUUID(),
    clockSkew: 0,
    reset: 0,
    ...UNKNOWN_DATA,
  }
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

  /** Runs one transaction; resolves with what `work` passed to `done` once the transaction is committed. */
  async function run<T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore, done: (result: T) => void) => void,
  ): Promise<T> {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        // strict: the metadata must not claim more than what reached the disk (a killed browser, a flat battery).
        const tx = db.transaction(STORE, mode, { durability: 'strict' })
        let result: T
        tx.oncomplete = () => resolve(result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
        work(tx.objectStore(STORE), (value) => {
          result = value
        })
      })
    } finally {
      db.close()
    }
  }

  const change = (patch: (meta: SyncMeta) => Partial<SyncMeta>, alsoDelete: string[] = []) =>
    run<SyncMeta>('readwrite', (store, done) => {
      const request = store.get(KEY)
      request.onsuccess = () => {
        const known = isSyncMeta(request.result)
        const meta = known ? (request.result as SyncMeta) : newSyncMeta()
        const changes = patch(meta)
        const next = { ...meta, ...changes }
        if (!known || Object.keys(changes).length > 0) store.put(next, KEY)
        for (const key of alsoDelete) store.delete(key)
        done(next)
      }
    })

  return {
    load: () => change(() => ({})),
    update: async (patch) => {
      await change(patch)
    },
    async pendingRestore() {
      const [restore, phase] = await run<[unknown, unknown]>('readonly', (store, done) => {
        const restore = store.get(RESTORE_KEY)
        const phase = store.get(PHASE_KEY)
        // The second one to be answered: requests of a transaction are answered in order.
        phase.onsuccess = () => done([restore.result, phase.result])
      })
      if (!isPendingRestore(restore)) return null
      if (phase === undefined) return restore
      return { ...restore, phase: phase === 'resumed' || phase === 'given-up' ? phase : 'writing' }
    },
    async stageRestore(restore) {
      await run<null>('readwrite', (store, done) => {
        store.put(restore, RESTORE_KEY)
        store.delete(PHASE_KEY)
        done(null)
      })
    },
    async markRestore(phase) {
      await run<null>('readwrite', (store, done) => {
        store.put(phase, PHASE_KEY)
        done(null)
      })
    },
    async finishRestore(patch) {
      await change(() => patch, [RESTORE_KEY, PHASE_KEY])
    },
  }
}
