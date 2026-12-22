// The storage writes themselves need a browser: e2e/sync-restore.spec.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SnapshotPayload } from '../sync-protocol'
import type { PendingRestore, SyncMeta } from './meta'
import { preparePayload } from './payload'
import { finishPendingRestore, withStorageLock } from './restore'

const payloadOf = (note: string): SnapshotPayload => ({ v: 1, localStorage: [['ghi-chu', note]], indexedDB: [] })

async function stored(note: string) {
  const { checksum, chunks } = await preparePayload(payloadOf(note), 0, 0, { maxBytes: 1_000, chunkBytes: 10 })
  return { checksum, chunks }
}

async function setup(pending: Partial<PendingRestore> | null = {}) {
  const next = await stored('mới')
  const log: string[] = []
  const finished: Partial<SyncMeta>[] = []
  const full = pending && { id: 7, createdAt: 700, conflict: true, next, previous: await stored('cũ'), ...pending }
  const store = {
    pendingRestore: async () => full,
    finishRestore: async (change: Partial<SyncMeta>) => {
      log.push('finish')
      finished.push(change)
    },
  }
  const write = vi.fn(async (payload: SnapshotPayload) => {
    log.push(`write:${payload.localStorage[0]?.[1] ?? 'trống'}`)
  })
  return { store, write, log, finished, next }
}

describe('finishPendingRestore', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('writes the snapshot, then records it as the base of this device', async () => {
    const t = await setup()
    await finishPendingRestore(t.store, t.write)
    expect(t.log).toEqual(['write:mới', 'finish'])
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
    await finishPendingRestore(t.store, t.write)
    expect(t.log).toEqual(['write failed', 'write:cũ', 'finish'])
    expect(t.finished).toEqual([{ restored: { ok: false, conflict: true } }])
  })

  it('empties the storage again when this device had no data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = await setup({ previous: null })
    t.write.mockRejectedValueOnce(new Error('QuotaExceededError'))
    await finishPendingRestore(t.store, t.write)
    expect(t.write).toHaveBeenLastCalledWith({ v: 1, localStorage: [], indexedDB: [] })
  })

  it('stays pending when neither can be written', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = await setup()
    t.write.mockRejectedValue(new Error('blocked'))
    await expect(finishPendingRestore(t.store, t.write)).rejects.toThrow('blocked')
    expect(t.finished).toEqual([])
  })

  it('never writes a stored snapshot that no longer matches its checksum', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const damaged = await stored('mới')
    damaged.checksum = 'ab'.repeat(32)
    const t = await setup({ next: damaged })
    await finishPendingRestore(t.store, t.write)
    expect(t.log).toEqual(['write:cũ', 'finish'])
  })

  it('does nothing when another tab has finished it', async () => {
    const t = await setup(null)
    await finishPendingRestore(t.store, t.write)
    expect(t.log).toEqual([])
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
