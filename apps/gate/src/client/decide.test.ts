import { describe, expect, it } from 'vitest'
import type { SyncSnapshotInfo } from '../sync-protocol'
import { decide, findUnconfirmed, type LocalData } from './decide'
import { newSyncMeta, type SyncMeta } from './meta'

const ME = 'device-me'
const OTHER = 'device-other'
/** IMPORT_DEVICE_ID of packages/shared/src/snapshots.ts, which the page script cannot import. */
const BACKUP = '00000000-0000-4000-8000-000000000000'
/** All times below are seconds from here. */
const DAY_0 = Date.UTC(2026, 11, 1)
const timeOf = (at: number) => DAY_0 + Math.round(at * 1_000)
/** What an app wrote by itself gets the time of its base + 1 ms. */
const MS = 0.001

const snapshot = (id: number, at: number, deviceId: string, baseVersion: number | null): SyncSnapshotInfo => ({
  id,
  createdAt: timeOf(at),
  checksum: `sum-${id}`,
  size: 1,
  chunks: 1,
  deviceId,
  baseVersion,
})

/** What an app created on a device without data: no date, see SyncUploadMeta.createdAt. */
const firstData = (id: number, deviceId: string) => ({ ...snapshot(id, 0, deviceId, null), createdAt: 1 })

const metaOf = (meta: Partial<SyncMeta>): SyncMeta => ({
  ...newSyncMeta(),
  deviceId: ME,
  ...meta,
  changedAt: meta.changedAt ? timeOf(meta.changedAt) : null,
})
const inOrder = (snapshots: SyncSnapshotInfo[]) =>
  snapshots.toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)

/** Like the loop: first goes on from an upload of this device whose answer never arrived. */
function run(snapshots: SyncSnapshotInfo[], from: Partial<SyncMeta>, local: Partial<LocalData> = {}) {
  const history = inOrder(snapshots)
  const latest = history[0] ?? null
  const meta = metaOf(from)
  const own = findUnconfirmed(latest, history, meta)
  if (own) {
    const { id, checksum, createdAt } = own
    const covered = createdAt > meta.baseCreatedAt + 1 ? createdAt : 0
    Object.assign(meta, { lastPushed: { checksum, id }, baseVersion: id, baseCreatedAt: createdAt })
    if ((meta.changedAt ?? 0) <= covered) meta.changedAt = null
  }
  return decide(latest, history, meta, {
    checksum: 'sum-local',
    disposable: false,
    wroteWhileOpening: false,
    ...local,
  })
}

const push = { type: 'push' }
const restore = (archive: boolean, conflict: boolean) => ({ type: 'restore', archive, conflict })
const basedOn = (id: number, at: number): Partial<SyncMeta> => ({
  lastPushed: { checksum: `sum-${id}`, id },
  baseVersion: id,
  baseCreatedAt: timeOf(at),
})

/** What the hub stores for a copy from a backup: made at that moment, from the copy that was in use (issue #64). */
describe('a copy that the owner brought back from a backup', () => {
  const imported = (id: number, at: number, baseVersion: number | null) => snapshot(id, at, BACKUP, baseVersion)

  it('takes the place of the data everywhere without a notice, also where that data came from', () => {
    expect(run([snapshot(1, 100, ME, null), imported(2, 200, 1)], basedOn(1, 100), { checksum: 'sum-1' })).toEqual(
      restore(false, false),
    )
    expect(run([snapshot(1, 100, OTHER, null), imported(2, 200, 1)], basedOn(1, 100), { checksum: 'sum-1' })).toEqual(
      restore(false, false),
    )
  })

  it('reaches devices that have more than the hub does, which keeps what they have', () => {
    // The hub lost everything: neither the base of the device nor its bytes are there.
    expect(run([imported(7, 200, null)], basedOn(5, 100), { checksum: 'sum-5' })).toEqual(restore(true, false))
    // A database made anew counts from 1 again, up to the id of the device's base or below it.
    expect(run([imported(5, 200, null)], basedOn(5, 100), { checksum: 'sum-5-old' })).toMatchObject({ type: 'restore' })
    expect(run([imported(1, 200, null)], basedOn(5, 100), { checksum: 'sum-5' })).toEqual(restore(true, false))
  })

  it('reaches a new device', () => {
    const empty = { disposable: true, empty: true }
    expect(run([imported(7, 200, null)], { fresh: true, startedEmpty: true }, empty)).toEqual(restore(false, false))
  })

  it('gives way to a change made after it', () => {
    const changed = { ...basedOn(1, 100), changedAt: 250 }
    expect(run([snapshot(1, 100, ME, null), imported(2, 200, 1)], changed)).toEqual(push)
  })
})

describe('decide when a page opens', () => {
  it('pushes when nobody else pushed since', () => {
    expect(run([], {})).toEqual(push)
    expect(run([snapshot(1, 100, ME, null)], basedOn(1, 100))).toEqual(push)
    // Based on what another device pushed, and changed here since.
    expect(run([snapshot(1, 100, OTHER, null)], { ...basedOn(1, 100), changedAt: 150 })).toEqual(push)
    // Its own upload was never confirmed (sent while the page was left): a change, or what the app rewrote.
    const own = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1)]
    expect(run(own, { ...basedOn(1, 100), changedAt: 200 })).toEqual(push)
    expect(run([snapshot(1, 100, ME, null), snapshot(2, 100 + MS, ME, 1)], basedOn(1, 100))).toEqual(push)
    expect(run([snapshot(1, 100, ME, null)], {})).toEqual(push)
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

  it('a change by the owner does not give way to what the app wrote by itself on another device', () => {
    const rewritten = [snapshot(1, 100, ME, null), snapshot(2, 100 + MS, OTHER, 1), snapshot(3, 100 + 2 * MS, OTHER, 2)]
    const opening = { wroteWhileOpening: true, changedWhileOpening: true }
    expect(run(rewritten, basedOn(1, 100), opening)).toEqual(push)
    // Not dated later than that: the clock of the device was wrong.
    expect(run(rewritten, { ...basedOn(1, 100), changedAt: 100 + MS })).toEqual(push)
    expect(run(rewritten, basedOn(1, 100), { ...opening, changedWhileOpening: false })).toEqual(restore(true, false))
    // Emptied by the owner: a change like any other.
    expect(run(rewritten, basedOn(1, 100), { ...opening, empty: true })).toEqual(push)
    // But while a page opens its data can be replaced at any moment: it does not compete with another change.
    const changed = [...rewritten, snapshot(4, 200, OTHER, 3)]
    expect(run(changed, basedOn(1, 100), opening)).toMatchObject({ type: 'restore', archive: true })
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

  it('goes on from its own unconfirmed upload when others have built on it', () => {
    // 2 is this device's first real data; another device's app rewrote it, and the owner went on here without a network.
    const history = [firstData(1, ME), snapshot(2, 200, ME, 1), snapshot(3, 200 + MS, OTHER, 2)]
    const meta = { ...basedOn(1, 0), baseCreatedAt: 1, startedEmpty: true, changedAt: 900 }
    expect(findUnconfirmed(inOrder(history)[0] ?? null, history, metaOf(meta))?.id).toBe(2)
    expect(run(history, meta)).toEqual(push)
    // One that nobody went on from lost against the latest, or still has to be compared with it.
    const others = [firstData(1, ME), snapshot(2, 200, ME, 1), snapshot(3, 300, OTHER, 1)]
    expect(findUnconfirmed(inOrder(others)[0] ?? null, others, metaOf(meta))).toBeUndefined()
  })

  it('does not take its own upload for unconfirmed when it was sent before the base was fetched', () => {
    // 5 was sent from here, but its answer was lost. The owner chose 4 again in the hub, which this device then got,
    // while the other device went on from 5. This device has the data of 4, not of 5.
    const history = [{ ...snapshot(4, 100, OTHER, null), createdAt: timeOf(500) }, snapshot(5, 300, ME, 4)]
    const built = inOrder([...history, snapshot(6, 600, OTHER, 5)])
    expect(findUnconfirmed(built[0] ?? null, built, metaOf(basedOn(4, 500)))).toBeUndefined()
  })

  it('tells the user when the other device replaced a pushed change without having seen it', () => {
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, OTHER, 1)]
    expect(run(history, basedOn(2, 200), { checksum: 'sum-2' })).toEqual(restore(false, true))
    // Also when that device went on from its own version.
    expect(run([...history, snapshot(4, 400, OTHER, 3)], basedOn(2, 200), { checksum: 'sum-2' })).toEqual(
      restore(false, true),
    )
    // Not when the replaced upload held no change by the user (createdAt of its base + 1).
    const quiet = [snapshot(1, 100, ME, null), snapshot(2, 100 + MS, ME, 1), snapshot(3, 300, OTHER, 1)]
    expect(run(quiet, basedOn(2, 100 + MS), { checksum: 'sum-2' })).toEqual(restore(false, false))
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

  it('empty storage never wins and is not worth keeping, unless the owner emptied it', () => {
    const others = [snapshot(1, 100, OTHER, null)]
    for (const meta of [{}, { fresh: true }]) {
      expect(run(others, meta, { empty: true })).toEqual(restore(false, false))
      expect(run([firstData(1, OTHER)], meta, { empty: true })).toEqual(restore(false, false))
    }
    // Emptied by the owner, offline: a change like any other, newer or older than the other device's.
    expect(run(others, { changedAt: 150 }, { empty: true })).toEqual(push)
    expect(run(others, { changedAt: 50 }, { empty: true })).toEqual(restore(true, true))
    const synced = [snapshot(1, 100, ME, null), snapshot(2, 200, OTHER, 1)]
    expect(run(synced, { ...basedOn(1, 100), changedAt: 300 }, { empty: true })).toEqual(push)
    expect(run(synced, { ...basedOn(1, 100), changedAt: 150 }, { empty: true })).toEqual(restore(true, true))
  })

  it('data changed back to an earlier state is a change that nobody has yet', () => {
    // 1: as before; 2: this device added something; 3: the other device changed 2. Then this device, offline, took back
    // what it had added: the same bytes as 1, but newer than 3.
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, OTHER, 2)]
    expect(run(history, { ...basedOn(2, 200), changedAt: 400 }, { checksum: 'sum-1' })).toEqual(push)
    // Older than 3: it loses. 1 is in the history, but may be the next one pruned: it is sent again, and kept.
    expect(run(history, { ...basedOn(2, 200), changedAt: 250 }, { checksum: 'sum-1' })).toEqual(restore(true, true))
    // The same as what this device is based on, or as something newer than the change: nothing to send.
    expect(run(history, { ...basedOn(2, 200), changedAt: 400 }, { checksum: 'sum-2' })).toEqual(restore(false, false))
    expect(run(history, { ...basedOn(2, 200), changedAt: 250 }, { checksum: 'sum-3' })).toEqual(push)
    // Dated exactly at the change, on another device that 4 then went on from: it has the change too.
    const later = [...history, snapshot(4, 400, OTHER, 3)]
    expect(run(later, { ...basedOn(2, 200), changedAt: 300 }, { checksum: 'sum-3' })).toEqual(restore(false, false))
  })

  it('the same data as a snapshot of another device is not sent by this one', () => {
    // 5: this device's base; 6: the other device deleted everything; 7: and added something. This device, offline,
    // deleted everything later than 7: the same bytes as 6, which this device never sent.
    const history = [snapshot(5, 500, ME, null), snapshot(6, 600, OTHER, 5), snapshot(7, 700, OTHER, 6)]
    for (const empty of [true, false]) {
      expect(run(history, { ...basedOn(5, 500), changedAt: 800 }, { checksum: 'sum-6', empty })).toEqual(push)
      expect(run(history, { ...basedOn(5, 500), changedAt: 650 }, { checksum: 'sum-6', empty })).toEqual(
        restore(true, true),
      )
    }
    // The base itself, or sent from here after it (its answer was lost, and 7 was made without it): nothing new.
    expect(run(history, { ...basedOn(5, 500), changedAt: 800 }, { checksum: 'sum-5' })).toEqual(restore(false, false))
    const lost = [snapshot(5, 500, ME, null), snapshot(6, 600, ME, 5), snapshot(7, 700, OTHER, 5)]
    expect(run(lost, { ...basedOn(5, 500), changedAt: 800 }, { checksum: 'sum-6' })).toEqual(restore(false, false))
  })

  it('a change made with the clock set back is still later than its base, also when compared with an older twin', () => {
    // 1 and 2 were sent from here; 3 came from the other device. The clock was set back, and corrected while offline:
    // the owner went back to the data of 1, dated before 1 itself.
    const history = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, OTHER, 2)]
    expect(run(history, { ...basedOn(2, 200), changedAt: 90 }, { checksum: 'sum-1' })).toEqual(restore(true, true))
  })

  describe('the hub has deleted every copy since, because the page now excludes more', () => {
    const newest = basedOn(9, 900)

    it('the newest data goes there again, also over what a device with older data has sent meanwhile', () => {
      expect(run([], newest)).toEqual(push)
      const older = [snapshot(10, 500 + MS, OTHER, 5)]
      expect(run(older, newest)).toEqual(push)
      expect(run(older, newest, { checksum: 'sum-9' })).toEqual(push)
      expect(run(older, { ...newest, changedAt: 950 })).toEqual(push)
      // What an app created on a device without data.
      expect(run([firstData(10, OTHER)], newest)).toEqual(push)
    })

    it('older data gives way to newer data all the same', () => {
      expect(run([snapshot(10, 900 + MS, OTHER, 9)], basedOn(5, 500), { checksum: 'sum-5' })).toEqual(
        restore(true, false),
      )
    })

    it('a base that is still there, or was pruned while others went on, is no such case', () => {
      const behind = [snapshot(10, 500, OTHER, 9), snapshot(9, 400, ME, null)]
      expect(run(behind, newest)).toMatchObject({ type: 'restore' })
      expect(run([snapshot(40, 1_000, OTHER, 39)], newest)).toMatchObject({ type: 'restore' })
    })

    it('empty storage does not come back as the newest data, unless the owner emptied it', () => {
      const older = [snapshot(10, 500, OTHER, 5)]
      const empty = { checksum: 'sum-empty', empty: true }
      expect(run(older, newest, empty)).toEqual(restore(false, false))
      expect(run(older, { ...newest, changedAt: 950 }, empty)).toEqual(push)
      expect(run(older, newest, { ...empty, checksum: 'sum-9' })).toEqual(push)
    })

    it('words that could not beat the others beat what an app created, and nothing else', () => {
      // 8 was sent from 1, what the app had created, and could not beat what was there.
      const outside = { lastPushed: { checksum: 'sum-8', id: 8 }, startedEmpty: true }
      const local = { checksum: 'sum-8' }
      for (const base of [{}, { baseVersion: 1, baseCreatedAt: 1 }]) {
        expect(run([firstData(10, OTHER)], { ...outside, ...base }, local)).toEqual(push)
        expect(run([snapshot(10, 500, OTHER, 5)], { ...outside, ...base }, local)).toMatchObject({ type: 'restore' })
      }
    })
  })

  describe('a device that began without data', () => {
    const began = { startedEmpty: true }

    it('never beats data that somebody changed, however new its own is; it is kept and told', () => {
      const others = [snapshot(1, 100, OTHER, null)]
      expect(run(others, { ...began, changedAt: 900 })).toEqual(restore(true, true))
      // Also when it has sent what its app created, and nothing else, before.
      const sample = { ...began, lastPushed: { checksum: 'sum-1', id: 1 }, baseVersion: 1, baseCreatedAt: 1 }
      expect(run([firstData(1, ME), snapshot(2, 200, OTHER, 1)], { ...sample, changedAt: 900 })).toEqual(
        restore(true, true),
      )
    })

    it('gets the data that it was based on, when the owner chose that in the hub instead of what was sent here', () => {
      // 3 was sent from 1 and could not beat 2.
      const history = [
        { ...firstData(1, OTHER), createdAt: timeOf(900) },
        snapshot(2, 200, OTHER, 1),
        snapshot(3, 200 - MS, ME, 1),
      ]
      const meta = { ...began, lastPushed: { checksum: 'sum-3', id: 3 }, baseVersion: 1, baseCreatedAt: 1 }
      expect(run(history, meta, { checksum: 'sum-3' })).toEqual(restore(false, false))
      // The same when it has no base at all and the hub chose an older upload of its own.
      const own = [snapshot(1, 900, ME, null), snapshot(2, 200, OTHER, null), snapshot(3, 200 - MS, ME, null)]
      const outside = { ...began, lastPushed: { checksum: 'sum-3', id: 3 } }
      expect(run(own, outside, { checksum: 'sum-3' })).toEqual(restore(false, false))
    })

    it('is like any other as soon as it has real data, or the others have none', () => {
      expect(run([firstData(1, OTHER)], { ...began, changedAt: 900 })).toEqual(push)
      const history = [snapshot(1, 100, OTHER, null), snapshot(2, 200, OTHER, 1)]
      expect(run(history, { ...began, ...basedOn(1, 100), changedAt: 900 })).toEqual(push)
    })
  })

  describe('an older snapshot that the owner made the latest again in the hub', () => {
    const chain = [snapshot(1, 100, ME, null), snapshot(2, 200, ME, 1), snapshot(3, 300, ME, 2)]
    const promoted = (id: number, at: number, all = chain) =>
      all.map((s) => (s.id === id ? { ...s, createdAt: timeOf(at) } : s))

    it('is restored silently on a device without changes, whoever made what was the latest', () => {
      const all = [...chain, snapshot(4, 400, OTHER, 3)]
      expect(run(promoted(2, 900, all), basedOn(4, 400), { checksum: 'sum-4' })).toEqual(restore(false, false))
      expect(run(promoted(1, 900), basedOn(3, 300), { checksum: 'sum-3' })).toEqual(restore(false, false))
      // The app rewrites its data when it starts: kept, but nothing to tell.
      expect(run(promoted(1, 900), basedOn(3, 300), { wroteWhileOpening: true })).toEqual(restore(true, false))
    })

    it('is fetched again when it is this device’s own upload, made from what it shows now', () => {
      // 2 was made the latest and fetched here, then 3.
      const all = promoted(3, 1_500, promoted(2, 900))
      expect(run(all, basedOn(2, 900), { checksum: 'sum-2' })).toEqual(restore(false, false))
    })

    it('is a normal conflict for a device with an unsent change', () => {
      const meta = { ...basedOn(3, 300), changedAt: 500 }
      expect(run(promoted(1, 900), meta)).toEqual(restore(true, true))
      expect(run(promoted(1, 900), { ...meta, changedAt: 950 })).toEqual(push)
    })

    it('that this device already shows needs nothing', () => {
      expect(run(promoted(1, 900), basedOn(3, 300), { checksum: 'sum-1' })).toEqual(push)
      expect(run(promoted(3, 900), basedOn(3, 300), { checksum: 'sum-3' })).toEqual(push)
    })

    it('counts as changed when it was chosen, also when it is this device’s base (D-70)', () => {
      // Different here, nobody knows when or why: like any change of unknown age.
      expect(run(promoted(3, 900), basedOn(3, 300))).toEqual(restore(true, true))
      // Only what the app rewrote while opening: nothing to tell.
      expect(run(promoted(3, 900), basedOn(3, 300), { wroteWhileOpening: true })).toEqual(restore(true, false))
      // Changed here before it was chosen, and never sent: it loses and is kept. Changed later: it wins.
      expect(run(promoted(3, 900), { ...basedOn(3, 300), changedAt: 500 })).toEqual(restore(true, true))
      expect(run(promoted(3, 900), { ...basedOn(3, 300), changedAt: 950 })).toEqual(push)
      // Sent while the page was left, and the answer was lost: it is in the history already.
      const sent = [...promoted(1, 900), snapshot(4, 400, ME, 1)]
      expect(run(sent, { ...basedOn(1, 100), changedAt: 400 }, { checksum: 'sum-4' })).toEqual(restore(false, false))
      // Changed and changed back before it was chosen: the data is what this device last sent, a change still noted.
      expect(run(promoted(1, 900), { ...basedOn(3, 300), changedAt: 500 }, { checksum: 'sum-3' })).toEqual(
        restore(false, false),
      )
    })

    it('a change that was sent while the page was left, and replaced by the older snapshot, is not taken for unsent', () => {
      // 3 arrived, but not its answer.
      const meta = { ...basedOn(2, 200), changedAt: 300 }
      expect(run(promoted(1, 900), meta, { checksum: 'sum-3' })).toMatchObject({ type: 'restore', archive: false })
    })
  })
})
