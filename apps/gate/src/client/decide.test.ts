import { describe, expect, it } from 'vitest'
import type { SyncSnapshotInfo } from '../sync-protocol'
import { decide, type LocalData } from './decide'
import { newSyncMeta, type SyncMeta } from './meta'

const ME = 'device-me'
const OTHER = 'device-other'
/** All times below count from here. */
const DAY_0 = Date.UTC(2026, 11, 1)

const snapshot = (id: number, at: number, deviceId: string, baseVersion: number | null): SyncSnapshotInfo => ({
  id,
  createdAt: DAY_0 + at,
  checksum: `sum-${id}`,
  size: 1,
  chunks: 1,
  deviceId,
  baseVersion,
})

/** What an app created on a device without data: no date, see SyncUploadMeta.createdAt. */
const firstData = (id: number, deviceId: string) => ({ ...snapshot(id, 0, deviceId, null), createdAt: 1 })

function run(snapshots: SyncSnapshotInfo[], meta: Partial<SyncMeta>, local: Partial<LocalData> = {}) {
  const changedAt = meta.changedAt ? DAY_0 + meta.changedAt : null
  const history = snapshots.toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)
  return decide(
    history[0] ?? null,
    history,
    { ...newSyncMeta(), deviceId: ME, ...meta, changedAt },
    { checksum: 'sum-local', disposable: false, wroteWhileOpening: false, ...local },
  )
}

const push = { type: 'push' }
const restore = (archive: boolean, conflict: boolean) => ({ type: 'restore', archive, conflict })
const basedOn = (id: number, at: number): Partial<SyncMeta> => ({
  lastPushed: { checksum: `sum-${id}`, id },
  baseVersion: id,
  baseCreatedAt: DAY_0 + at,
})

describe('decide when a page opens', () => {
  it('pushes when nobody else pushed since', () => {
    expect(run([], {})).toEqual(push)
    expect(run([snapshot(1, 100, ME, null)], basedOn(1, 100))).toEqual(push)
    // Based on what another device pushed, and changed here since.
    expect(run([snapshot(1, 100, OTHER, null)], { ...basedOn(1, 100), changedAt: 150 })).toEqual(push)
    // Its own upload was never confirmed (sent while the page was left).
    expect(run([snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1)], basedOn(1, 100))).toEqual(push)
  })

  it('fetches its own newer version when a restore replaced the data that another tab had just sent', () => {
    // 2 was being restored here while another tab still sent 3, made from 1.
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, OTHER, 1), snapshot(3, 300, ME, 1)]
    expect(run(history, basedOn(2, 200), { checksum: 'sum-2' })).toEqual(restore(false, false))
    // Two tabs sent 2 and 3 from the same base, and only the answer to 2 arrived: nothing to fetch.
    const tabs = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, ME, 1)]
    expect(run(tabs, { ...basedOn(2, 200), changedAt: 300 })).toEqual(push)
  })

  it('pushes (nothing, in effect) when another device has the very same data', () => {
    expect(run([snapshot(1, 100, OTHER, null)], {}, { checksum: 'sum-1' })).toEqual(push)
  })

  it('restores silently when this device changed nothing', () => {
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, OTHER, 1)]
    expect(run(history, basedOn(1, 100), { checksum: 'sum-1' })).toEqual(restore(false, false))
  })

  it('restores silently on a device whose only data is what the app just created', () => {
    expect(run([snapshot(1, 100, OTHER, null)], {}, { disposable: true })).toEqual(restore(false, false))
  })

  it('both changed: the newer change wins', () => {
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, OTHER, 1)]
    expect(run(history, { ...basedOn(1, 100), changedAt: 201 })).toEqual(push)
    expect(run(history, { ...basedOn(1, 100), changedAt: 199 })).toEqual(restore(true, true))
    // Equal times: the snapshot that is already the latest stays.
    expect(run(history, { ...basedOn(1, 100), changedAt: 200 })).toEqual(restore(true, true))
  })

  it('never synced, with data whose age nobody knows: kept in the history, the other data is used, the user is told', () => {
    expect(run([snapshot(1, 100, OTHER, null)], {})).toEqual(restore(true, true))
    expect(run([snapshot(1, 100, OTHER, null)], {}, { wroteWhileOpening: true })).toEqual(restore(true, true))
  })

  it('never synced, with data whose age nobody knows: beats what an app created by itself on another device', () => {
    expect(run([firstData(1, OTHER)], {})).toEqual(push)
    expect(run([firstData(1, OTHER)], {}, { wroteWhileOpening: true })).toEqual(push)
    // Both only have what the app created: the first upload stays.
    expect(run([firstData(1, OTHER)], {}, { disposable: true })).toEqual(restore(false, false))
    expect(run([firstData(1, OTHER)], { fresh: true })).toEqual(restore(true, true))
  })

  it('what an app created by itself gives way: without a notice once it was sent, else it is kept and told', () => {
    expect(run([snapshot(1, 100, OTHER, null)], { fresh: true })).toEqual(restore(true, true))
    const history = [firstData(1, ME), snapshot(2, 200, OTHER, null)]
    expect(run(history, { ...basedOn(1, 0), fresh: true }, { checksum: 'sum-1' })).toEqual(restore(false, false))
    // A change by the user is a change, whatever the data was before.
    expect(run([snapshot(1, 100, OTHER, null)], { fresh: true, changedAt: 50 })).toEqual(restore(true, true))
    expect(run([snapshot(1, 100, OTHER, null)], { fresh: true, changedAt: 150 })).toEqual(push)
  })

  it('data the app rewrote while starting is kept without bothering the user; an unexplained difference is told', () => {
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, OTHER, 1)]
    expect(run(history, basedOn(1, 100), { wroteWhileOpening: true })).toEqual(restore(true, false))
    expect(run(history, basedOn(1, 100), { wroteWhileOpening: false })).toEqual(restore(true, true))
  })

  it('a device that changed nothing since its version was pruned from the history is not told about a conflict', () => {
    const history = [snapshot(40, 4000, OTHER, 39), snapshot(41, 4100, OTHER, 40)]
    expect(run(history, basedOn(2, 200), { checksum: 'sum-2' })).toEqual(restore(true, false))
  })

  it('a change that was sent while the page was left, and then built on by the other device, is no conflict', () => {
    // 2 is this device's unconfirmed upload; the other device restored it and made 3.
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, OTHER, 2)]
    const meta = { ...basedOn(1, 100), changedAt: 200 }
    expect(run(history, meta, { checksum: 'sum-2' })).toEqual(restore(false, false))
    // The app rewrote something at start-up, so the checksum no longer tells.
    expect(run(history, meta, { wroteWhileOpening: true })).toEqual(restore(true, false))
    // A change after that upload is a real conflict.
    expect(run(history, { ...meta, changedAt: 250 })).toEqual(restore(true, true))
    expect(run(history, { ...meta, changedAt: 350 })).toEqual(push)
  })

  it('tells the user when the other device replaced a pushed change without having seen it', () => {
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, OTHER, 1)]
    expect(run(history, basedOn(2, 200), { checksum: 'sum-2' })).toEqual(restore(false, true))
    // Also when that device went on from its own version.
    expect(run([...history, snapshot(4, 400, OTHER, 3)], basedOn(2, 200), { checksum: 'sum-2' })).toEqual(
      restore(false, true),
    )
    // Not when the replaced upload held no change by the user (createdAt of its base + 1).
    const quiet = [snapshot(1, 100, ME, null), snapshot(2, 101, ME, 1), snapshot(3, 300, OTHER, 1)]
    expect(run(quiet, basedOn(2, 101), { checksum: 'sum-2' })).toEqual(restore(false, false))
  })

  it('a restored snapshot that a third device replaced is not this device’s conflict', () => {
    const history = [snapshot(1, 100, 'third', null), snapshot(2, 200, OTHER, null)]
    expect(run(history, basedOn(1, 100), { checksum: 'sum-1' })).toEqual(restore(false, false))
  })

  it('ends on a base that points forward or at itself', () => {
    const history = [snapshot(2, 200, ME, null), snapshot(3, 300, OTHER, 3), snapshot(4, 400, OTHER, 3)]
    expect(run(history, basedOn(2, 200), { checksum: 'sum-2' })).toEqual(restore(false, true))
    const forward = [snapshot(2, 200, ME, null), snapshot(3, 300, OTHER, 4), snapshot(4, 400, OTHER, 3)]
    expect(run(forward, basedOn(2, 200), { checksum: 'sum-2' })).toEqual(restore(false, true))
  })
})
