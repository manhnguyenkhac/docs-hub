// The storage writes themselves need a browser: e2e/sync-restore.spec.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SnapshotPayload } from '../sync-protocol'
import { MAX_RESTORE_TRIES, newSyncMeta, type PendingRestore, type SyncMeta, UNKNOWN_DATA } from './meta'
import { preparePayload } from './payload'
import {
  clearRestoreFlag,
  finishPendingRestore,
  OPEN_WITHOUT_SYNC,
  OPENED_WITHOUT_SYNC,
  RESTORE_FLAG,
  RESTORE_PENDING,
  withStorageLock,
} from './restore'

const payloadOf = (note: string): SnapshotPayload => ({ v: 1, localStorage: [['ghi-chu', note]], indexedDB: [] })

async function stored(note: string) {
  const { checksum, chunks } = await preparePayload(payloadOf(note), 0, 0, { maxBytes: 1_000, chunkBytes: 10 })
  return { checksum, chunks }
}

async function setup(pending: Partial<PendingRestore> | null = {}, meta: Partial<SyncMeta> = {}) {
  const next = await stored('mới')
  const log: string[] = []
  const finished: Partial<SyncMeta>[] = []
  const full = pending && { id: 7, createdAt: 700, conflict: true, next, previous: await stored('cũ'), ...pending }
  const store = {
    load: async () => ({ ...newSyncMeta(), ...meta }),
    pendingRestore: async () => full,
    markRestore: async (phase: string) => {
      log.push(phase)
    },
    finishRestore: async (change: Partial<SyncMeta>) => {
      log.push('finish')
      finished.push(change)
    },
  }
  const write = vi.fn(async (payload: SnapshotPayload) => {
    log.push(`write:${payload.localStorage[0]?.[1] ?? 'trống'}`)
  })
  /** What the device holds when the restore is about to be written: what it held when that was decided. */
  const checksum = vi.fn(async () => full?.previous?.checksum ?? 'sum-seed')
  return { store, storage: { write, checksum }, write, checksum, log, finished, next }
}

describe('finishPendingRestore', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('writes the snapshot, then records it as the base of this device', async () => {
    const t = await setup()
    // As often as allowed: the page load that follows never restores again.
    expect(await finishPendingRestore(t.store, t.storage)).toBe(MAX_RESTORE_TRIES)
    expect(t.log).toEqual(['writing', 'write:mới', 'finish'])
    expect(t.finished).toEqual([
      {
        lastPushed: { checksum: t.next.checksum, id: 7 },
        baseVersion: 7,
        baseCreatedAt: 700,
        changedAt: null,
        restored: { ok: true, conflict: true },
      },
    ])
  })

  it('puts the old data back when the snapshot cannot be written, and keeps the old base', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = await setup()
    t.write.mockImplementationOnce(async () => {
      t.log.push('write failed')
      throw new Error('QuotaExceededError')
    })
    expect(await finishPendingRestore(t.store, t.storage)).toBe(MAX_RESTORE_TRIES)
    expect(t.log).toEqual(['writing', 'write failed', 'write:cũ', 'finish'])
    expect(t.finished).toEqual([{ restored: { ok: false, conflict: true } }])
  })

  it('empties the storage again when this device had no data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = await setup({ previous: null }, { fresh: true })
    t.write.mockRejectedValueOnce(new Error('QuotaExceededError'))
    await finishPendingRestore(t.store, t.storage)
    expect(t.write).toHaveBeenLastCalledWith({ v: 1, localStorage: [], indexedDB: [] })
  })

  it('stays pending when neither can be written', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = await setup()
    t.write.mockRejectedValue(new Error('blocked'))
    await expect(finishPendingRestore(t.store, t.storage)).rejects.toThrow('blocked')
    expect(t.finished).toEqual([])
  })

  it('never writes a stored snapshot that no longer matches its checksum', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const damaged = await stored('mới')
    damaged.checksum = 'ab'.repeat(32)
    const t = await setup({ next: damaged })
    await finishPendingRestore(t.store, t.storage)
    expect(t.log).toEqual(['writing', 'write:cũ', 'finish'])
  })

  it('does nothing when another tab has finished it', async () => {
    const t = await setup(null)
    expect(await finishPendingRestore(t.store, t.storage)).toBe(0)
    expect(t.log).toEqual([])
  })

  it('writes nothing when the data is no longer what was decided about, or cannot be compared', async () => {
    const changed = await setup({ tries: 1 })
    changed.checksum.mockResolvedValue('sum-typed in another window')
    const unreadable = await setup()
    unreadable.checksum.mockRejectedValue(new Error('cannot encode a value of type Error'))
    expect(await finishPendingRestore(changed.store, changed.storage)).toBe(2)
    expect(await finishPendingRestore(unreadable.store, unreadable.storage)).toBe(1)
    for (const t of [changed, unreadable]) expect(t.log).toEqual(['finish'])
    expect(changed.finished).toEqual([{ restored: { ok: false, conflict: true, tries: 2 } }])
  })

  it('what the app created here may have been cut short by the reload: only a change by the owner counts', async () => {
    const seed = await setup({ previous: null }, { fresh: true })
    await finishPendingRestore(seed.store, seed.storage)
    expect(seed.log).toEqual(['writing', 'write:mới', 'finish'])
    for (const meta of [{ fresh: false }, { fresh: true, changedAt: 5 }]) {
      const typed = await setup({ previous: null }, meta)
      await finishPendingRestore(typed.store, typed.storage)
      expect(typed.log).toEqual(['finish'])
    }
  })

  it('goes on from the start once something was written, whatever the half-written data looks like', async () => {
    for (const phase of ['writing', 'resumed'] as const) {
      const t = await setup({ phase })
      t.checksum.mockResolvedValue('sum-half')
      await finishPendingRestore(t.store, t.storage)
      expect(t.log).toEqual(['write:mới', 'finish'])
    }
  })

  it('never writes over what the owner did after he chose to open the page without sync', async () => {
    const t = await setup({ phase: 'given-up' })
    t.checksum.mockResolvedValue('sum-typed without sync')
    expect(await finishPendingRestore(t.store, t.storage)).toBe(0)
    expect(t.log).toEqual([])
  })

  it('a deletion after the page was reset forgets everything about the earlier data, and counts as no restore', async () => {
    const t = await setup({ reset: 9 })
    expect(await finishPendingRestore(t.store, t.storage)).toBe(0)
    expect(t.finished).toEqual([{ ...UNKNOWN_DATA, reset: 9 }])
  })

  it('only that deletion covers what the page’s own list keeps out of snapshots', async () => {
    const erased = await setup({ reset: 9 })
    await finishPendingRestore(erased.store, erased.storage)
    expect(erased.write.mock.calls).toEqual([[payloadOf('mới'), true]])

    const failed = await setup({ reset: 9 })
    failed.write.mockRejectedValueOnce(new Error('đầy bộ nhớ'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await finishPendingRestore(failed.store, failed.storage)
    const restored = await setup()
    await finishPendingRestore(restored.store, restored.storage)
    expect([failed.write.mock.calls[1], restored.write.mock.calls[0]]).toEqual([
      [payloadOf('cũ')],
      [payloadOf('mới'), false],
    ])
  })
})

describe('clearRestoreFlag', () => {
  it('removes the flag of a restore, never the choice of another tab to open the page without sync', () => {
    for (const [value, left] of [
      [RESTORE_PENDING, null],
      [OPEN_WITHOUT_SYNC, OPEN_WITHOUT_SYNC],
      [OPENED_WITHOUT_SYNC, OPENED_WITHOUT_SYNC],
    ]) {
      const items = new Map([[RESTORE_FLAG, value]])
      const storage = {
        getItem: (key: string) => items.get(key) ?? null,
        removeItem: (key: string) => items.delete(key),
      } as unknown as Storage
      clearRestoreFlag(storage)
      expect(items.get(RESTORE_FLAG) ?? null).toBe(left)
    }
  })
})

describe('withStorageLock', () => {
  it('runs the work inside the lock, or directly in a browser without Web Locks', async () => {
    const request = vi.fn((_name: string, _options: LockOptions, work: () => Promise<string>) => work())
    const nav = { locks: { request } } as unknown as Navigator
    expect(await withStorageLock(nav, 'exclusive', async () => 'xong')).toBe('xong')
    expect(request).toHaveBeenCalledWith('__docs_hub_sync', { mode: 'exclusive' }, expect.any(Function))
    expect(await withStorageLock({} as Navigator, 'shared', async () => 'xong')).toBe('xong')
  })
})
