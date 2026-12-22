// Random orders of everything that can happen on several devices, run through the real sync loop against a model of the
// gate. The model knows which data holds which change, and checks the promises itself instead of trusting the loop:
// - a change the owner made is never overwritten before the gate has it, and never beaten or pushed out of the history
//   by what an app wrote by itself;
// - the newest change wins, on every device;
// - what a device has from before the page was reset reaches the gate only when the owner said so;
// - the copies that the hub deletes, because the page now excludes more, cost nobody the newest change;
// - once the hub knows of a name, what it stands for reaches the gate from no page, whichever list that page has, and
//   stays on its device, until a version that does not sync has the list without the name. That sync.js leaves out what
//   is on its list is not tried here: the model does that by itself (exclude.test.ts, e2e, gate tests). Which list is in
//   force after a new version is the hub's own rule (changeExclusions); that the hub gives it the right lists is tried in
//   its tests.
import { changeExclusions } from '@docs-hub/shared/sync-exclude'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncSnapshotInfo } from '../sync-protocol'
import { createSyncLoop, OPENING_MS, OWNER_WRITE_MS, PREPARE_DEBOUNCE_MS, type SyncLoop } from './loop'
import { MAX_RESTORE_TRIES, newSyncMeta, type PendingRestore, type SyncMeta, UNKNOWN_DATA } from './meta'
import type { PreparedSnapshot } from './payload'
import type { SyncState, UploadIds, UploadResult } from './transport'

/** Small repeatable pseudo-random generator (mulberry32). */
function randomOf(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** `edit`: the last change by the owner it contains; `rewrite`: what the app itself changed since. */
interface Data {
  edit: string
  rewrite: number
  /** How often the page had been reset when this data was made, or when the owner chose to keep it. */
  epoch: number
  /** A key that differs per device. The first name on the page's list of what is never uploaded stands for it. */
  pin?: string
}

interface Snapshot extends SyncSnapshotInfo {
  edit: string
  edited: boolean
}

/** One random order each. A failure names its seed: put it here alone to look at it, or more of them to search. */
const SEEDS = Array.from({ length: 1_200 }, (_, i) => i + 1)
const START = Date.UTC(2026, 11, 1)
const MINUTE = 60_000
/** SYNC_KEEP_SNAPSHOTS, and SYNC_KEEP_UNEDITED of them for the newest without a change by the owner. */
const KEPT = 30
const KEPT_UNEDITED = 3
/** Below it nobody has changed the data (SyncUploadMeta.createdAt). */
const FIRST_CHANGE = 1e12
/** What the app creates on a device without data. */
const SEED = 'seed'
const HALF = 'half-written'
/** A setting that the owner switches on and off: data that comes back, on any device. */
const ON = 'on'
const OFF = 'off'
/** Checksum of storage without any key or record. */
const EMPTY = 'nothing'
const isEdit = (edit: string | undefined) => edit !== undefined && edit !== SEED && edit !== HALF
/** `list`: how many names the page's list has for whoever takes the snapshot. */
const checksumOf = ({ edit, rewrite, pin }: Data, list: number) =>
  JSON.stringify({ edit, rewrite, ...(list === 0 && { pin }) })
/** The gate's answer to a page that goes by another list than the hub's. */
const OTHER_LIST = 412
/** Its answer while the page does not sync, or is removed. */
const SYNC_OFF = 403
/** The names on a list of this length: a longer list has those of a shorter one. The first one stands for the PIN. */
const namesOf = (list: number) => Array.from({ length: list }, (_, i) => `localStorage:${i}`)
const settle = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve()
}

class Gate {
  /** What is kept, and everything there ever was. */
  snapshots: Snapshot[] = []
  readonly all: Snapshot[] = []
  resets = 0
  /** Names on the page's list, as the hub knows it: also while the page does not sync, and after it was removed. */
  list = 0
  /** How often the hub has deleted every copy because of a new name. */
  wipes = 0
  isSyncing = true
  private readonly clock: () => number

  constructor(clock: () => number) {
    this.clock = clock
  }

  inOrder() {
    return this.snapshots.toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)
  }

  has(edit: string) {
    return this.snapshots.some((s) => s.edit === edit)
  }

  store(snap: PreparedSnapshot, edit: string, ids: UploadIds, list: number): UploadResult {
    if (!this.isSyncing) return { ok: false, status: SYNC_OFF, disable: true }
    if (list !== this.list) return { ok: false, status: OTHER_LIST, disable: true }
    if (ids.reset < this.resets) return { ok: false, status: 409, disable: false }
    const latest = this.inOrder()[0] ?? null
    const { checksum, edited = false } = snap
    const above = (latest?.createdAt ?? 0) + 1
    const createdAt = Math.min(snap.createdAt, Math.max(this.clock(), above))
    if (latest?.checksum === checksum) {
      if (edited) Object.assign(latest, { edited, createdAt: Math.max(latest.createdAt, createdAt) })
      return { ok: true, id: latest.id, duplicate: true, previous: null }
    }
    const { deviceId, baseVersion } = ids
    const id = this.all.length + 1
    const stored = { id, createdAt, checksum, size: 1, chunks: 1, deviceId, baseVersion, edit, edited }
    const previous = latest && { ...latest }
    this.all.push(stored)
    this.snapshots.push(stored)
    this.prune(stored)
    return { ok: true, id, duplicate: false, previous }
  }

  private prune(stored: Snapshot) {
    const last = this.inOrder()[0]
    const unedited = this.snapshots.filter((s) => !s.edited).toSorted((a, b) => b.id - a.id)
    const reserved = unedited.slice(0, KEPT_UNEDITED)
    const rank = (s: Snapshot) => (s === stored ? 3e9 : reserved.includes(s) ? 2e9 : s.edited ? 1e9 : 0) + s.id
    const kept = this.snapshots.toSorted((a, b) => rank(b) - rank(a)).slice(0, KEPT)
    this.snapshots = this.snapshots.filter((s) => s === last || kept.includes(s))
  }

  /** The owner makes an older snapshot the latest again in the hub. */
  promote(snapshot: Snapshot) {
    snapshot.createdAt = Math.max(this.clock(), (this.inOrder()[0]?.createdAt ?? 0) + 1)
  }

  reset() {
    this.resets++
    this.snapshots = []
  }

  /** The hub sees a page.json with one more name: every copy it keeps may hold what the name stands for. */
  addName() {
    this.list++
    this.wipe()
  }

  /** A version made in the hub, with `list` names in its page.json. */
  publish(sync: boolean, list: number, isRestore = false) {
    const held = namesOf(this.list)
    const { kept, added } = changeExclusions({ held, written: held, next: { sync, names: namesOf(list) }, isRestore })
    this.isSyncing = sync
    this.list = list + kept.length
    if (added.length > 0) this.wipe()
  }

  private wipe() {
    this.wipes++
    this.snapshots = []
  }
}

class World {
  time = START
  gate = new Gate(() => this.time)
  log: string[] = []
  edits = 0
  rewrites = 0
  /**
   * Names on the list in the HTML that the page's address serves: the deploy comes before or after the hub's part, and
   * a push can forget a name that the hub keeps.
   */
  deployed = 0
  /**
   * The owner has said that the PIN is never uploaded, and has not taken that back with a version that does not sync.
   * Kept apart from the gate's list, which may be wrong.
   */
  isPinSecret = false
  /** The last change, or older version chosen again, that takes part in "the newer one wins"; '?': not certain which. */
  newest = SEED
  /** Some device had data before the first sync. Its age is unknown: it counts as changed when it is first sent. */
  hasOldData = false
  /**
   * Some data is of unknown age: a tab was killed or closed after an edit but before the gate answered, or somebody used
   * the page while nobody was watching. Such a change is kept like any other, but it may win or lose against its real
   * order.
   */
  lostTheTime = false
  /**
   * The owner has chosen a version, by making an older snapshot the latest again or by keeping his data after a reset:
   * what was made from that one may lose to it.
   */
  hasChosen = false
  /** Edits that the owner went back to later, with the very same bytes: they can come back after newer ones. */
  readonly wentBackTo = new Set<string>()
  /** What the owner changed when he made each edit. */
  readonly madeFrom = new Map<string, string>()
  /** Broken promises. Not thrown: the loop would take an error for a failed upload and go on. */
  readonly violations: string[] = []
  readonly devices: Device[] = []
  readonly random: () => number

  constructor(random: () => number) {
    this.random = random
  }

  violated(text: string) {
    this.violations.push(text)
    this.say(`VIOLATION: ${text}`)
  }

  chance(p: number) {
    return this.random() < p
  }

  isOlder(edit: string, than: string) {
    for (let at = this.madeFrom.get(than); at; at = this.madeFrom.get(at)) if (at === edit) return true
    return false
  }

  say(text: string) {
    this.log.push(`${Math.round((this.time - START) / 1000)}s ${text}`)
  }
}

interface Page {
  loop: SyncLoop
  openedAt: number
  startedEmpty: boolean
  /** When the owner last did something in it. */
  input: number | null
  visible: boolean
  contact: boolean
  /** An edit whose time is not saved yet. */
  untimed: boolean
  /** Sync is off, and nothing was ever synced: what the owner changes is not recorded. */
  blind: boolean
  /** The owner is asked whose data this is. */
  asked: boolean
  /** The gate already had data that somebody changed when this page last heard from it. */
  metRealData: boolean
  /** It was told that the latest, with a change by the owner in it, is the data it has. */
  hasWon: boolean
  /** Names on the list in its HTML. */
  list: number
  /** Gate.wipes when it last asked. A name that is taken off and declared again in between deletes the copies unseen. */
  wipes: number
}

class Device {
  data: Data | null = null
  meta: SyncMeta = newSyncMeta()
  pending: PendingRestore | null = null
  /** What sessionStorage says about the last restore. */
  tries = 0
  page: Page | null = null
  /**
   * Took part in data that somebody changed; until then a few words typed here must not beat it. `mayHaveJoined`: it
   * did, but the answer that says so may never have reached it.
   */
  joined = false
  mayHaveJoined = false
  /** What sync.js has told the owner on this device. */
  readonly notices: string[] = []

  readonly world: World
  readonly name: string
  readonly skew: number
  /** The app rewrites its data whenever it starts. */
  readonly restless: boolean
  /** How often a step fails, loses its answer or ends with the tab being killed. */
  trouble: number
  /** The first change by the owner here also sets a PIN. */
  choosesPin = false
  /** Names on the list in the HTML that this device has loaded last, which it also opens offline. */
  private html: number | null = null
  /** Set while an edit and its time are being saved; see edit(). */
  private steady = false
  /** The data before the last edit made here: the owner can take that edit back, which gives the very same bytes. */
  private undo: Data | null = null
  /** The owner emptied the storage here, and the gate may not have that yet. */
  private emptied = false
  /** Gate.wipes when the pending restore was staged. */
  private stagedAt = 0
  /** Answers to uploads that became the latest with a change by the owner in them. */
  private readonly winners = new WeakSet<UploadResult>()
  /** Epoch of every data this device has sent or may send, by checksum. */
  private readonly epochs = new Map<string, number>()

  constructor(world: World, name: string, skew: number, restless: boolean, trouble: number) {
    this.world = world
    this.name = name
    this.skew = skew
    this.restless = restless
    this.trouble = trouble
  }

  private say(text: string) {
    this.world.say(`${this.name} ${text}`)
  }

  private hold(restore: PendingRestore | null): void {
    this.pending = restore
    this.stagedAt = this.world.gate.wipes
  }

  /** The restore comes to nothing; the page load that follows decides again. */
  private drop({ conflict, tries = 0 }: PendingRestore) {
    this.pending = null
    this.tries = tries + 1
    this.meta.restored = { ok: false, conflict, tries: this.tries }
  }

  /** What sync.js does before the app runs. A crash leaves the storage half-written, and the record in place. */
  private finishRestore() {
    const { pending, world } = this
    if (!pending) return true
    const list = this.html ?? 0
    const hasChanged = pending.previous
      ? (this.data ? checksumOf(this.data, list) : EMPTY) !== pending.previous.checksum
      : !this.meta.fresh || this.meta.changedAt !== null
    if (!pending.phase && hasChanged) {
      this.say('drops the restore: the data has changed')
      this.drop(pending)
      return true
    }
    const before = this.data
    // Deleted because the owner said so, or together with the history of the earlier page.
    const isGone = pending.reset !== undefined || before?.epoch !== world.gate.resets
    // Or the hub has deleted all copies since, with the one this device had sent before the restore.
    const isWiped = this.stagedAt !== world.gate.wipes
    if (before && isEdit(before.edit) && !isGone && !isWiped && !world.gate.has(before.edit)) {
      world.violated(`${this.name} overwrites ${before.edit}, which is nowhere else`)
    }
    if (world.chance(this.trouble)) {
      this.say('crashes while the restore is written')
      this.data = { edit: HALF, rewrite: 0, epoch: 0 }
      pending.phase = 'writing'
      return false
    }
    this.pending = null
    if (pending.reset !== undefined) {
      this.say('deletes the data of the earlier page')
      this.data = null
      this.joined = false
      Object.assign(this.meta, UNKNOWN_DATA, { reset: pending.reset })
      return true
    }
    const next = world.gate.all.find((s) => s.id === pending.id)
    if (!next) throw new Error('restored a snapshot the gate never had')
    const isCertain = !world.lostTheTime && !world.hasChosen && !isGone && !world.wentBackTo.has(next.edit)
    if (before && isCertain && world.isOlder(next.edit, before.edit)) {
      world.violated(`${this.name} replaces ${before.edit} by ${next.edit}, which it was made from`)
    }
    // It belongs to the page as it was when the restore was decided. Empty: the app creates its data when it starts.
    const kept = list > 0 && { pin: before?.pin }
    this.data =
      next.checksum === EMPTY ? null : { ...(JSON.parse(next.checksum) as Data), epoch: this.meta.reset, ...kept }
    if (pending.createdAt >= FIRST_CHANGE) this.joined = true
    this.tries = MAX_RESTORE_TRIES
    Object.assign(this.meta, {
      lastPushed: { checksum: next.checksum, id: next.id },
      baseVersion: next.id,
      baseCreatedAt: pending.createdAt,
      changedAt: null,
      restored: { ok: true, conflict: pending.conflict },
    })
    this.say(`restored ${next.edit} (#${next.id})`)
    return true
  }

  /** A number: refused. */
  private state(page: Page): SyncState | number {
    const { gate } = this.world
    if (!gate.isSyncing) {
      this.say('is refused: the page does not sync')
      this.goBlind(page)
      return SYNC_OFF
    }
    if (page.list !== gate.list) {
      this.say('is refused: another list')
      return OTHER_LIST
    }
    page.wipes = gate.wipes
    const history = gate.inOrder().map((s) => ({ ...s }))
    const { data } = this
    // What an app creates by itself is nobody's, and the same data as the page has now belongs to it.
    const isSame = data !== null && history[0]?.checksum === checksumOf(data, page.list)
    if (data && (data.edit === SEED || isSame)) data.epoch = gate.resets
    if (isSame && (history[0]?.createdAt ?? 0) >= FIRST_CHANGE) page.hasWon = true
    return { enabled: true, skew: -this.skew, hubPage: null, reset: gate.resets, latest: history[0] ?? null, history }
  }

  /** Whether the owner changes anything from now on, and when, is only recorded on a device that has synced before. */
  private goBlind(page: Page) {
    page.blind = this.meta.baseVersion === null
    if (page.blind) this.world.lostTheTime = true
  }

  /** Stores it in the gate, and checks the promises about the gate's contents where they can be broken. */
  private upload(page: Page, snap: PreparedSnapshot, ids: UploadIds, reason: string): UploadResult {
    const { world } = this
    const { gate } = world
    // Empty data is stored like the app's first data; emptied by the owner, it is real data all the same.
    const { edit } = snap.empty ? { edit: SEED } : (JSON.parse(snap.checksum) as Data)
    if (edit === HALF) world.violated('half-written data is pushed')
    const holdsPin = !snap.empty && (JSON.parse(snap.checksum) as Data).pin !== undefined
    const isFirst = !gate.has(edit)
    const before = gate.snapshots
    const result = gate.store(snap, edit, ids, page.list)
    this.say(
      `pushes ${edit} (${reason}${snap.edited ? ', edited' : ''}) as #${result.ok ? result.id : result.status}, at ${Math.round((snap.createdAt - START) / 1000)}s`,
    )
    if (!result.ok) {
      if (result.status === SYNC_OFF) this.goBlind(page)
      return result
    }
    // Data of unknown age counts as changed when it is first sent, and the hub may have deleted the newer data that
    // would have come first. That goes to the history when its device sends it.
    const isUndated = snap.edited && reason !== 'archive' && this.meta.baseVersion === null
    if (gate.wipes > 0 && isUndated && this.meta.changedAt === null) {
      world.newest = '?'
      if (edit === SEED) world.hasOldData = false
    }
    if (holdsPin && world.isPinSecret) world.violated(`the PIN of ${this.name} reaches the gate`)
    if (edit === SEED) this.emptied = false
    if (isEdit(edit) && this.epochs.get(snap.checksum) !== gate.resets) {
      world.violated(`${this.name} sends ${edit}, from before the page was reset`)
    }
    // What an app creates by itself is nobody's, so it is sent again without asking.
    if (this.data?.edit === SEED) this.data.epoch = gate.resets
    const last = gate.inOrder()[0]
    const lost = result.previous && gate.all[result.previous.id - 1]
    // Then it takes what the app writes for a change that the gate has already.
    const missedWipe = page.wipes !== gate.wipes
    if (!world.lostTheTime && !missedWipe && isEdit(edit)) {
      if (isFirst && !snap.edited) world.violated(`${edit} is sent as if the app had written it`)
      if (!snap.edited && lost && last?.id === result.id && isEdit(lost.edit) && lost.edit !== edit) {
        world.violated(`a write by the app beats ${lost.edit}`)
      }
    }
    // An edit that nobody saw can be taken for a write by the app.
    const marked = before.filter((s) => isEdit(s.edit) && (s.edited || !world.lostTheTime))
    for (const gone of marked.filter((s) => !gate.has(s.edit))) {
      // Only newer changes by the owner, and the newest few app writes, can take its place.
      const newer = gate.snapshots.filter((s) => s.edited && s.id > gone.id).length
      if (newer < KEPT - KEPT_UNEDITED - 1) world.violated(`${gone.edit} is pushed out of the history`)
    }
    // The owner made the same bytes on this device: the device that sent the latest snapshot now took part in data that
    // somebody changed, and it may go on from there although the answer to its own upload never reached it.
    const merged = result.duplicate && snap.edited ? gate.all[result.id - 1] : undefined
    for (const d of world.devices)
      d.mayHaveJoined ||= merged?.deviceId === d.meta.deviceId && merged.createdAt >= FIRST_CHANGE
    // The hub made this device's own base the latest again.
    if (result.previous?.id === ids.baseVersion && (result.previous?.createdAt ?? 0) >= FIRST_CHANGE) {
      this.mayHaveJoined = true
      this.winners.add(result)
    }
    if (last?.id === result.id && last.createdAt >= FIRST_CHANGE) {
      const isNewcomer = !this.joined && !this.mayHaveJoined && this.meta.startedEmpty && page.metRealData
      if (isNewcomer && lost && isEdit(lost.edit)) {
        world.violated(`a newcomer beats ${lost.edit}`)
      }
      this.mayHaveJoined = true
      this.winners.add(result)
    }
    return result
  }

  async open(online: boolean) {
    if (this.page) return
    const { world } = this
    // A service worker of the app can serve the page as it was, also with a connection.
    const isStale = this.html !== null && this.html !== world.deployed && (!online || world.chance(0.2))
    if (!isStale) this.html = world.deployed
    const list = this.html ?? 0
    if (this.pending && !this.pending.phase && world.chance(0.1)) {
      // Something emptied localStorage: the flag is gone and the app runs first.
      this.say('opens without the flag of the restore')
      this.drop(this.pending)
      this.tries = 0
    } else if (!this.finishRestore()) return
    const { tries } = this
    this.tries = 0
    const page: Page = {
      loop: undefined as unknown as SyncLoop,
      openedAt: world.time,
      startedEmpty: this.data === null,
      input: null,
      visible: true,
      contact: false,
      untimed: false,
      blind: false,
      asked: false,
      metRealData: false,
      hasWon: false,
      list,
      wipes: world.gate.wipes,
    }
    const alive = () => this.page === page
    /** A tab can be killed whenever it waits for something: whatever it was doing never continues. */
    const maybeDie = () => {
      if (!alive()) return true
      if (this.steady || !world.chance(this.trouble)) return false
      this.say('is killed')
      if (page.untimed) world.lostTheTime = true
      this.page = null
      return true
    }
    const step = <T>(work: () => T): Promise<T> => {
      if (maybeDie()) return new Promise(() => {})
      const result = work()
      return maybeDie() ? new Promise(() => {}) : Promise.resolve(result)
    }
    const snapshotOf = (gen: number, data: Data | null): PreparedSnapshot => {
      const checksum = data ? checksumOf(data, page.list) : EMPTY
      if (data) this.epochs.set(checksum, data.epoch)
      return { gen, createdAt: 0, size: 1, checksum, chunks: [new Uint8Array(1)], chunkChecksums: [], empty: !data }
    }
    page.loop = createSyncLoop({
      prepare: (gen) =>
        step(() => {
          if (this.pending) throw new Error('a restore is not finished')
          return snapshotOf(gen, this.data)
        }),
      prepareNothing: async () => snapshotOf(0, null),
      fetchState: () =>
        step(() => {
          if (world.chance(this.trouble)) return { status: 0, state: null }
          const state = this.state(page)
          if (typeof state === 'number') return { status: state, state: null }
          page.metRealData = (state.latest?.createdAt ?? 0) >= FIRST_CHANGE
          return { status: 200, state }
        }),
      upload: (snap, ids, reason) =>
        step((): UploadResult => {
          if (world.chance(this.trouble)) return { ok: false, status: 0, disable: false }
          const result = this.upload(page, snap, ids, reason)
          // Stored, but the answer is lost.
          return world.chance(this.trouble) ? { ok: false, status: 0, disable: false } : result
        }).then((result) => {
          if (this.winners.has(result)) page.hasWon = true
          return result
        }),
      download: () =>
        step(() => {
          if (world.chance(this.trouble)) throw new Error('download failed')
          return [new Uint8Array(1)]
        }),
      loadMeta: () => step(() => structuredClone(this.meta)),
      updateMeta: (change) =>
        step(() => {
          const next = change(structuredClone(this.meta))
          // A reset settled by forgetting the base, as when the data of the earlier page is deleted: what this device took
          // part in was the earlier page.
          if (next.reset !== undefined && next.reset > this.meta.reset && next.baseVersion === null) this.joined = false
          Object.assign(this.meta, next)
          // A tab can be killed between the answer and this.
          if (page.hasWon && this.meta.baseCreatedAt >= FIRST_CHANGE) this.joined = true
        }),
      stageRestore: (restore) => step(() => this.hold(restore)),
      cancelRestore: () => step(() => this.hold(null)),
      reloadToRestore: () => {
        this.page = null
      },
      restoreTries: tries,
      startedEmpty: async () => page.startedEmpty,
      hasExcluded: async () => page.list > 0 && this.data?.pin !== undefined,
      sinceInput: () => (page.input === null ? Number.POSITIVE_INFINITY : world.time - page.input),
      sinceOpen: () => world.time - page.openedAt,
      notify: (kind) => {
        this.notices.push(kind)
        if (kind === 'reset') page.asked = true
      },
      localStorageChanged: () => false,
      isVisible: () => page.visible,
      now: () => world.time + this.skew,
      emit: () => {},
    })
    this.page = page
    this.say(online ? 'opens' : 'opens offline')
    // sync.js runs before the app, which creates its first data a moment later.
    await settle()
    if (!alive()) return
    if (!this.data) this.data = { edit: SEED, rewrite: 0, epoch: world.gate.resets }
    if (page.startedEmpty) page.loop.markDirty()
    if (this.restless) this.rewrite()
    if (world.chance(0.15)) await this.edit()
    if (online && world.chance(0.1)) {
      this.say('sees no sync in this visit')
      page.loop.disable()
      this.goBlind(page)
      page.contact = true
      await settle()
    } else if (online) await this.contact()
    else if (alive()) void page.loop.offline()
    await settle()
    page.untimed = false
    if (!this.pending || this.page) return
    if (isEdit(this.data.edit) && world.chance(0.1)) {
      this.say('is changed while it reloads, by a window without sync.js or a worker')
      this.data = { ...this.data, edit: `${this.name}${++world.edits}`, rewrite: 0 }
      world.lostTheTime = true
    }
    // The restore begins with a reload, and the app comes back by itself.
    if (!world.chance(this.trouble)) await this.open(online)
  }

  async contact() {
    const { page, world } = this
    if (!page || page.contact) return
    page.contact = true
    const state = this.state(page)
    if (typeof state === 'number') {
      void page.loop.disable(state)
      return settle()
    }
    page.metRealData = (state.latest?.createdAt ?? 0) >= FIRST_CHANGE
    const { data } = this
    if (data) {
      // What was made in the few seconds since the page began to open counts as made for the page as it is now.
      if (page.startedEmpty && world.time - page.openedAt < OPENING_MS) data.epoch = state.reset
    }
    void page.loop.start(state)
    await settle()
    page.untimed = false
  }

  private rewrite() {
    if (!this.page || !this.data) return
    this.data = { ...this.data, rewrite: ++this.world.rewrites }
    this.page.loop.markDirty()
  }

  /**
   * The time of a change is saved at once, and exactly 2 s after the last one. A browser that is killed before that keeps
   * the change (it still reaches the history), but not its time, so it may lose to an older one: not tried here.
   */
  async edit() {
    const { page, world, data } = this
    if (!page || !data) return
    const edit = `${this.name}${++world.edits}`
    world.madeFrom.set(edit, data.edit)
    this.undo = data
    await this.change({ ...data, edit, rewrite: 0, ...(this.choosesPin && { pin: this.name }) }, edit)
  }

  /** The owner takes back his last edit here: the data is byte for byte what it was before. */
  async goBack() {
    const { page, world, data, undo } = this
    if (!page || !data || !undo) return
    this.undo = null
    world.wentBackTo.add(undo.edit)
    // Back to what this device has already sent, or to its base: as if the edit had never been made. What the newest
    // change is then depends on what happened elsewhere in the meantime.
    const isSent = this.isSent(checksumOf(undo, page.list))
    // Back to what the app created by itself, on purpose: like deleting everything.
    if (undo.edit === SEED && !isSent) world.hasOldData = false
    await this.change(
      { ...undo, epoch: data.epoch },
      `back to ${undo.edit}${isSent ? ', as sent' : ''}`,
      isSent ? '?' : undo.edit,
    )
  }

  /** The owner deletes everything: no key and no record is left. The app creates its first data again when it starts. */
  async empty() {
    const { page, world, data } = this
    if (!page || !data) return
    this.undo = data
    // Nothing of what any device had before is needed any more. Empty data is stored as the app's first data.
    world.hasOldData = false
    world.wentBackTo.add(SEED)
    this.emptied = true
    // Sent as it is, or as the app's first data that it creates again on the next load: the same on every device.
    const isSent = this.isSent(EMPTY) || this.isSent(checksumOf({ edit: SEED, rewrite: 0, epoch: 0 }, page.list))
    await this.change(null, 'everything deleted', isSent ? '?' : SEED, data.epoch)
  }

  /** The owner switches something on or off: the very same bytes as on any other device that is switched the same way. */
  async toggle() {
    const { page, world, data } = this
    if (!page || !data) return
    const edit = data.edit === ON ? OFF : ON
    this.undo = data
    world.wentBackTo.add(edit)
    const next = { ...data, edit, rewrite: 0 }
    await this.change(next, `switches ${edit}`, this.isSent(checksumOf(next, page.list)) ? '?' : edit)
  }

  /**
   * The same bytes as this device sent last, as its base, or as what it sent since: decide() counts them as sent. Not
   * the same bytes from another device: this device has not sent its change.
   */
  private isSent(checksum: string) {
    const { lastPushed, baseVersion, deviceId } = this.meta
    const fromHere = (s: Snapshot) =>
      baseVersion !== null &&
      s.checksum === checksum &&
      (s.id === baseVersion || (s.deviceId === deviceId && s.id > baseVersion))
    return lastPushed?.checksum === checksum || this.world.gate.snapshots.some(fromHere)
  }

  private async change(next: Data | null, what: string, newest = what, epoch = next?.epoch ?? 0) {
    const { page, world } = this
    if (!page) return
    this.data = next
    page.input = world.time
    if (page.blind) {
      this.say(`edits unseen: ${what}`)
      page.loop.markDirty()
      return
    }
    this.steady = true
    page.loop.markDirty()
    const opening = !page.contact && world.time - page.openedAt < OPENING_MS
    this.say(`edits: ${what}${opening ? ' (while opening)' : ''}`)
    page.untimed = opening
    // A few words on a device that began with nothing only win when there is nothing else. Nor is a change certain on a
    // device that has never synced: its data is below real data on the gate (D-73), whether it began with nothing (which
    // a tab killed early may not have recorded) or has data of unknown age.
    const isCertain = !opening && (this.joined || (this.meta.baseVersion !== null && !this.meta.startedEmpty))
    // What a device still has from before a reset is not part of the page. Nor is a change made where the reset is not
    // settled yet (unknown, or asked about): it is a change to the earlier page's data, even a deletion of all of it.
    const isOfThePage = epoch === world.gate.resets && (opening || this.meta.reset === world.gate.resets)
    if (isOfThePage) world.newest = isCertain ? newest : '?'
    await settle()
    await vi.advanceTimersByTimeAsync(PREPARE_DEBOUNCE_MS)
    await settle()
    this.steady = false
  }

  /** Nobody touches the device for a while, and the app saves something every few minutes. */
  async idle(rounds: number) {
    const { page, world } = this
    if (!page) return
    this.say(`is left alone, and the app saves by itself ${rounds} times`)
    world.time += OWNER_WRITE_MS + 1
    for (let i = 0; i < rounds && this.page === page; i++) {
      world.time += MINUTE + Math.floor(world.random() * 5 * MINUTE)
      this.rewrite()
      await vi.advanceTimersByTimeAsync(PREPARE_DEBOUNCE_MS)
      await settle()
      if (world.chance(0.3)) {
        await this.hide()
        await this.show()
      } else void page.loop.tick()
      await settle()
    }
  }

  async hide() {
    if (!this.page) return
    this.page.visible = false
    void this.page.loop.flush('hidden')
    await settle()
  }

  async show() {
    if (!this.page || this.page.visible) return
    this.page.visible = true
    void this.page.loop.show()
    await settle()
  }

  async answer(keep: boolean) {
    const { page, world, data } = this
    if (!page?.asked || !data) return
    page.asked = false
    this.say(keep ? `keeps ${data.edit} for the page as it is now` : 'wants the earlier data deleted')
    if (keep) {
      world.hasChosen = true
      data.epoch = world.gate.resets
      this.epochs.set(checksumOf(data, page.list), data.epoch)
      page.input = world.time
      // The page has the very same data already: that is not a change, and comes before what others have not sent yet.
      const isCovered = world.gate.inOrder()[0]?.checksum === checksumOf(data, page.list)
      if (!isCovered) world.newest = data.edit
    } else if (data.edit === world.newest || world.isOlder(world.newest, data.edit)) world.newest = '?'
    void page.loop.answerReset(keep)
    await settle()
    // Killed before the answer was saved, or the gate refuses the page: it is asked again.
    if (keep && (this.page !== page || this.meta.reset !== world.gate.resets)) world.newest = '?'
    if (!keep && this.pending && !this.page) await this.open(true)
  }

  async close() {
    if (!this.page) return
    void this.page.loop.flush('pagehide')
    await settle()
    this.say('closes')
    if (this.page?.untimed) this.world.lostTheTime = true
    this.page?.loop.stop()
    this.page = null
  }

  /** The browser deletes everything the page has stored, as iOS does after some weeks without a visit. */
  async evict() {
    await this.close()
    this.say('loses its storage')
    const { world, data } = this
    if (world.hasOldData) {
      // Perhaps the only copy.
      world.hasOldData = false
      world.lostTheTime = true
    }
    if (data && data.edit === world.newest && !world.gate.has(data.edit)) world.newest = '?'
    // Emptied storage is sent as the app's first data, which the gate may hold from long before.
    if (this.emptied && world.newest === SEED) world.newest = '?'
    // A change not sent yet, back to data that the gate has from before: only the change itself is gone.
    if (this.meta.changedAt !== null && world.newest === (data?.edit ?? SEED)) world.newest = '?'
    this.emptied = false
    this.data = null
    this.undo = null
    this.meta = newSyncMeta()
    this.pending = null
    this.joined = false
  }
}

async function run(seed: number) {
  const random = randomOf(seed)
  const world = new World(random)
  const { gate } = world
  const DAY = 86_400_000
  const trouble = [0, 0.03, 0.12][seed % 3] ?? 0
  const devices = ['A', 'B', 'C'].slice(0, 2 + (seed % 2)).map((name) => {
    const skew = [0, DAY, -DAY, 5_000][Math.floor(random() * 4)] ?? 0
    const device = new Device(world, name, skew, world.chance(0.3), trouble)
    if (seed % 5 === 0 && world.chance(0.5)) {
      device.data = { edit: `old-${name}`, rewrite: 0, epoch: 0 }
      world.hasOldData = true
    }
    return device
  })
  world.devices.push(...devices)
  /** What the owner does in the hub: rare, and not in every order, so that the plain cases are tried as well. */
  const hub = (action: number) => {
    const older = gate.inOrder().slice(1)
    const chosen = older[Math.floor(random() * older.length)]
    if (action < 0.03 && chosen) {
      world.say(`the hub makes #${chosen.id} (${chosen.edit}) the latest again`)
      gate.promote(chosen)
      world.hasChosen = true
      // That makes it real data also for a newcomer that made it or may hold the same, sample data as well.
      for (const d of devices) d.mayHaveJoined ||= chosen.edit === SEED || chosen.deviceId === d.meta.deviceId
      world.newest = chosen.edit
      world.hasOldData = false
    } else if (action >= 0.03 && action < 0.045) {
      world.say('the hub resets the page')
      gate.reset()
      world.newest = SEED
      world.hasOldData = false
    } else return false
    return true
  }
  /** Every copy is deleted: only what a device has is left. */
  const wiped = () => {
    // Who went back to what the app created has sent that before: now it is the owner's change.
    if (world.wentBackTo.has(SEED)) world.hasOldData = false
    // The hub's choice of an older version is known to those that had seen it.
    if (world.hasChosen || !devices.some((d) => (d.data?.edit ?? SEED) === world.newest)) world.newest = '?'
  }
  /** The hub learns of the new list, and deletes every copy. */
  const addName = () => {
    world.say('the hub adds a name to the list and deletes every copy')
    gate.addName()
    world.isPinSecret = true
    wiped()
  }
  const deploy = () => {
    world.say('the page is deployed with one more name')
    world.deployed++
  }
  /** A push without a name that the page still has: the hub keeps it, and the next deploy brings it back. */
  const forget = () => {
    world.say('the page is deployed without the last name of its list')
    world.deployed--
  }
  /** One more name for what is never uploaded: the hub's part and the deploy come in either order. */
  const lists = (action: number) => {
    const isSettled = gate.list === world.deployed
    if (action >= (isSettled ? 0.05 : 0.3)) return false
    if (isSettled && gate.list > 0 && world.chance(0.4)) forget()
    else if (isSettled ? world.chance(0.5) : gate.list < world.deployed) addName()
    else deploy()
    return true
  }
  let isRemoved = false
  const publish = (sync: boolean, list: number, isRestore = false) => {
    const { wipes } = gate
    gate.publish(sync, list, isRestore)
    world.say(
      `${isRestore ? 'an older' : 'a new'} version, sync ${sync ? 'on' : 'off'}, has ${list} names: the hub has ${gate.list}`,
    )
    // The hub writes the names it keeps into page.json. Pages from before are still open, or come from a service worker.
    world.deployed = gate.list
    if (list > 0) world.isPinSecret = true
    else if (!sync && !isRestore) world.isPinSecret = false
    if (gate.wipes > wipes) wiped()
  }
  /** Sync goes off and on again, with whatever list each version has; or the page is removed, and an old version is back. */
  const versions = (action: number) => {
    if (gate.list !== world.deployed || action >= (gate.isSyncing ? 0.06 : 0.3)) return false
    // A version that has forgotten all of them is the most likely one to go wrong.
    const list = world.chance(0.5) ? 0 : Math.floor(random() * (gate.list + 2))
    if (!gate.isSyncing) {
      publish(true, list, isRemoved)
      isRemoved = false
    } else if (world.chance(0.5)) publish(false, list)
    else {
      world.say('the hub removes the page')
      isRemoved = true
      gate.isSyncing = false
      gate.reset()
      world.newest = SEED
      world.hasOldData = false
    }
    return true
  }
  // Half of the orders, so that the others stay as they were before there were lists. Half of those have versions, too.
  const hasLists = seed % 4 > 1
  const hasVersions = seed % 8 > 5
  if (hasLists) for (const device of devices) device.choosesPin = world.chance(0.5)
  try {
    for (let i = 0; i < 30; i++) {
      world.time += 1_000 + Math.floor(random() * 30_000)
      const device = devices[Math.floor(random() * devices.length)] as Device
      if (seed % 2 === 1 && hub(random())) continue
      if (hasVersions && versions(random())) continue
      if (hasLists && lists(random())) continue
      const action = random()
      if (device.page?.asked && world.chance(0.5)) await device.answer(world.chance(0.5))
      else if (!device.page) await (action < 0.04 ? device.evict() : device.open(world.chance(0.8)))
      else if (action < 0.27) await device.edit()
      else if (action < 0.3) await device.toggle()
      else if (action < 0.33) await device.goBack()
      else if (action < 0.36) await device.empty()
      else if (action < 0.58) await (device.page.visible ? device.hide() : device.show())
      else if (action < 0.7) await device.contact()
      else if (action < 0.8) await device.idle(1 + Math.floor(random() * 20))
      else await device.close()
      await settle()
      if (world.isPinSecret && gate.snapshots.some((s) => s.checksum.includes('"pin"'))) {
        world.violated('the gate keeps a copy with a PIN')
      }
    }
    // Everything works again; every device is closed and opened until all have met.
    while (world.deployed < gate.list) deploy()
    while (gate.list < world.deployed) addName()
    if (!gate.isSyncing) publish(true, 0, isRemoved)
    for (const device of devices) device.trouble = 0
    for (let round = 0; round < 3; round++) {
      for (const device of devices) {
        world.time += MINUTE
        await device.close()
        const calm = vi.spyOn(world, 'chance').mockReturnValue(false)
        await device.open(true)
        await settle()
        if (device.page?.asked) await device.answer(false)
        await settle()
        await device.close()
        calm.mockRestore()
      }
    }
    expect(world.violations).toEqual([])
    const shown = devices.map((d) => d.data?.edit)
    expect(new Set(shown).size, `devices show ${shown.join(', ')}`).toBe(1)
    if (world.hasOldData) expect(shown[0], 'data of unknown age beats what the app created').not.toBe(SEED)
    else if (world.newest !== '?' && !world.lostTheTime) expect(shown[0], 'the newest change wins').toBe(world.newest)
  } catch (error) {
    throw new Error(`seed ${seed}: ${(error as Error).message}\n${world.log.join('\n')}`)
  }
}

describe('several devices', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('in random order: no change of the owner is lost, beaten by an app or sent to another page, and all agree', async () => {
    const failures: string[] = []
    for (const seed of SEEDS) await run(seed).catch((error: Error) => failures.push(error.message))
    expect(failures.length, failures.slice(0, 3).join('\n\n')).toBe(0)
  }, 240_000)

  const setup = () => {
    const world = new World(() => 0.999)
    const device = (name: string) => new Device(world, name, 0, false, 0)
    const pass = (ms: number) => {
      world.time += ms
    }
    return { world, pass, gate: world.gate, phone: device('phone'), laptop: device('laptop') }
  }

  it('a laptop tab open since the morning does not beat the edit on the phone, nor fill the history', async () => {
    const { world, pass, gate, phone, laptop } = setup()
    await laptop.open(true)
    pass(MINUTE)
    await laptop.edit()
    await laptop.hide()
    await laptop.show()
    await phone.open(true)
    pass(MINUTE)
    await phone.edit()
    const edit = phone.data?.edit ?? ''
    await phone.close()
    await laptop.idle(200)
    expect(gate.inOrder()[0]?.edit).toBe(edit)
    expect(gate.snapshots.length).toBeLessThan(10)
    await laptop.close()
    await laptop.open(true)
    expect(laptop.data?.edit).toBe(edit)
    expect(world.violations).toEqual([])
  })

  it('the same data as another device sent earlier is still a change of its own when it is made later', async () => {
    for (const change of ['toggle', 'empty'] as const) {
      const { world, pass, gate, phone, laptop } = setup()
      await laptop.open(true)
      await laptop.edit()
      pass(MINUTE)
      await laptop.close()
      // The phone switches something on, or deletes everything, then adds something.
      await phone.open(true)
      pass(MINUTE)
      await phone[change]()
      pass(MINUTE)
      await phone.close()
      await phone.open(true)
      pass(MINUTE)
      await phone.edit()
      pass(MINUTE)
      await phone.close()
      // Later, without a connection, the laptop does the same as the phone first did.
      await laptop.open(false)
      pass(MINUTE)
      await laptop[change]()
      pass(MINUTE)
      await laptop.close()
      const sameAsPhone = gate.snapshots.find((s) => s.deviceId === phone.meta.deviceId && s.edit === world.newest)
      expect(sameAsPhone, change).toBeDefined()
      await laptop.open(true)
      await laptop.close()
      expect(gate.inOrder()[0]?.edit, change).toBe(world.newest)
      await phone.open(true)
      expect(phone.data?.edit, change).toBe(world.newest)
      expect(world.violations).toEqual([])
    }
  })

  it('an edit that lost a conflict stays in the history, whatever an app uploads by itself afterwards', async () => {
    const { world, pass, gate, phone, laptop } = setup()
    for (const device of [laptop, phone]) {
      await device.open(true)
      pass(MINUTE)
      await device.edit()
      await device.close()
      pass(MINUTE)
    }
    await laptop.open(true)
    await laptop.close()
    await laptop.open(false)
    pass(MINUTE)
    await laptop.edit()
    const lost = laptop.data?.edit ?? ''
    await phone.open(true)
    pass(MINUTE)
    await phone.edit()
    await phone.close()
    await laptop.close()
    await laptop.open(true)
    expect(laptop.data?.edit).not.toBe(lost)
    expect(gate.snapshots.find((s) => s.edit === lost)).toMatchObject({ edited: true })
    // 40 visits with an app that saves something each time.
    const before = gate.all.length
    for (let i = 0; i < 40; i++) {
      await phone.open(true)
      await phone.idle(1)
      await phone.close()
      pass(MINUTE)
    }
    expect(gate.all.length - before).toBeGreaterThanOrEqual(40)
    expect(gate.snapshots.length).toBeLessThanOrEqual(KEPT + 1)
    expect(gate.has(lost)).toBe(true)
    expect(world.violations).toEqual([])
  })

  it('a device whose browser has deleted everything gets the data back', async () => {
    const { world, pass, gate, phone } = setup()
    await phone.open(true)
    pass(MINUTE)
    await phone.edit()
    const edit = phone.data?.edit ?? ''
    await phone.evict()
    pass(14 * 24 * 60 * MINUTE)
    await phone.open(true)
    expect(phone.data?.edit).toBe(edit)
    expect(gate.inOrder()[0]?.edit).toBe(edit)
    expect(world.violations).toEqual([])
  })

  it('a copy that the owner uses again in the hub reaches the device that sent it, unless that was changed later', async () => {
    for (const unsent of ['none', 'before', 'after'] as const) {
      const { world, pass, gate, phone } = setup()
      const sent: string[] = []
      await phone.open(true)
      for (let i = 0; i < 2; i++) {
        pass(MINUTE)
        await phone.edit()
        sent.push(phone.data?.edit ?? '')
        await phone.hide()
        await phone.show()
      }
      await phone.close()
      const [x, y] = sent
      expect(gate.inOrder().map((s) => s.edit)).toEqual([y, x, SEED])
      const reuse = () => {
        pass(MINUTE)
        gate.promote(gate.snapshots.find((s) => s.edit === x) as Snapshot)
        // As in the random orders: going back to an older version is the owner's choice.
        world.hasChosen = true
      }
      if (unsent === 'after') reuse()
      if (unsent !== 'none') {
        // Changed without a network: the gate does not know of it.
        pass(MINUTE)
        await phone.open(false)
        pass(MINUTE)
        await phone.edit()
        await phone.close()
      }
      const z = phone.data?.edit ?? ''
      if (unsent !== 'after') reuse()
      pass(MINUTE)
      await phone.open(true)
      const winner = unsent === 'after' ? z : x
      expect(phone.data?.edit, unsent).toBe(winner)
      expect(gate.inOrder()[0]?.edit, unsent).toBe(winner)
      // Only a change of the owner beaten by another one is worth a notice; it stays in the history.
      if (unsent === 'before') expect(gate.snapshots.find((s) => s.edit === z)).toMatchObject({ edited: true })
      expect(phone.notices, unsent).toEqual({ none: [], before: ['replaced'], after: ['kept'] }[unsent])
      expect(world.violations).toEqual([])
    }
  })

  describe('the hub has deleted every copy, because the page now says that the PIN must never be uploaded', () => {
    /** The laptop has not seen the last edit, made on the phone. */
    const wiped = async (pin: boolean) => {
      const all = setup()
      const { pass, gate, world, phone, laptop } = all
      for (const device of [phone, laptop, phone]) {
        device.choosesPin = pin
        await device.open(true)
        pass(MINUTE)
        await device.edit()
        await device.close()
        pass(MINUTE)
      }
      expect(gate.snapshots.length).toBeGreaterThan(2)
      const deploy = () => {
        gate.addName()
        world.deployed++
      }
      deploy()
      return { ...all, deploy, newest: phone.data?.edit ?? '', older: laptop.data?.edit ?? '' }
    }
    const visit = async (device: Device) => {
      await device.open(true)
      await device.close()
    }

    for (const pin of [true, false]) {
      const what = pin ? 'with a PIN' : 'without one'
      it(`a device ${what} sends its data again, also when nothing changes on it`, async () => {
        const { world, gate, phone, newest } = await wiped(pin)
        await visit(phone)
        expect(gate.snapshots).toMatchObject([{ edit: newest, edited: true }])
        expect(phone.notices).toEqual([])
        expect(world.violations).toEqual([])
      })

      it(`the newest change wins, whichever device ${what} comes first, and also after one more name`, async () => {
        for (const first of ['phone', 'laptop'] as const) {
          const { world, pass, gate, deploy, newest, older, ...devices } = await wiped(pin)
          const order = [devices[first], first === 'phone' ? devices.laptop : devices.phone]
          for (let round = 0; round < 2; round++) {
            for (const device of [...order, ...order]) {
              await visit(device)
              pass(MINUTE)
            }
            expect([devices.phone.data?.edit, devices.laptop.data?.edit], first).toEqual([newest, newest])
            expect(gate.inOrder()[0]?.edit, first).toBe(newest)
            if (round === 0) expect(gate.has(older), first).toBe(true)
            if (pin) expect([devices.phone.data?.pin, devices.laptop.data?.pin]).toEqual(['phone', 'laptop'])
            deploy()
          }
          expect(devices.phone.notices, first).toEqual([])
          expect(world.violations).toEqual([])
        }
      })
    }

    it('the list grows twice while both devices are offline, and their pages come back with the list from before', async () => {
      const { world, pass, gate, phone, laptop } = setup()
      for (const device of [phone, laptop]) {
        device.choosesPin = true
        await device.open(true)
        pass(MINUTE)
        await device.edit()
        await device.close()
        pass(MINUTE)
      }
      const offline = async (device: Device) => {
        await device.open(false)
        pass(MINUTE)
        await device.edit()
        await device.close()
        pass(MINUTE)
      }
      const grow = () => {
        gate.addName()
        world.deployed++
      }
      await offline(laptop)
      grow()
      await offline(phone)
      grow()
      // Back online, with the page as a service worker of the app still has it: nothing goes out.
      await phone.open(false)
      await phone.contact()
      await phone.close()
      expect(gate.snapshots).toEqual([])
      const [newest, older] = [phone.data?.edit ?? '', laptop.data?.edit ?? '']
      for (const device of [laptop, phone, laptop]) {
        await visit(device)
        pass(MINUTE)
      }
      expect([phone.data, laptop.data]).toMatchObject([
        { edit: newest, pin: 'phone' },
        { edit: newest, pin: 'laptop' },
      ])
      expect(gate.has(older)).toBe(true)
      expect(world.violations).toEqual([])
    })

    it('a push that forgets the name stops the sync until the name is back, and nothing is lost', async () => {
      const { world, pass, gate, newest, phone, laptop } = await wiped(true)
      await visit(phone)
      world.deployed--
      for (const device of [laptop, phone]) {
        pass(MINUTE)
        await device.open(true)
        await device.edit()
        await device.close()
      }
      const edit = phone.data?.edit ?? ''
      expect(gate.snapshots.map((s) => s.edit)).toEqual([newest])
      world.deployed++
      for (const device of [laptop, phone, laptop]) {
        pass(MINUTE)
        await visit(device)
      }
      expect([phone.data, laptop.data]).toMatchObject([
        { edit, pin: 'phone' },
        { edit, pin: 'laptop' },
      ])
      expect(world.violations).toEqual([])
    })

    it('a page that is still open with the old list sends nothing any more, and its change is not lost', async () => {
      const { world, pass, gate, phone, laptop } = setup()
      phone.choosesPin = true
      await phone.open(true)
      pass(MINUTE)
      await phone.edit()
      await phone.hide()
      await phone.show()
      gate.addName()
      world.deployed++
      pass(MINUTE)
      await phone.edit()
      const edit = phone.data?.edit ?? ''
      await phone.close()
      expect(gate.snapshots).toEqual([])
      pass(MINUTE)
      await visit(phone)
      await visit(laptop)
      expect(laptop.data?.edit).toBe(edit)
      expect(laptop.data?.pin).toBeUndefined()
      expect(phone.data?.pin).toBe('phone')
      expect(world.violations).toEqual([])
    })
  })

  describe('a version without the name of the PIN', () => {
    /** Each device has a PIN of its own and a change; the phone's is the newest. */
    const change = async ({ world, pass, phone, laptop }: ReturnType<typeof setup>) => {
      for (const device of [laptop, phone]) {
        device.choosesPin = true
        await device.open(true)
        pass(MINUTE)
        await device.edit()
        await device.close()
        pass(MINUTE)
      }
      world.deployed = world.gate.list
    }
    const publish = ({ world, gate }: ReturnType<typeof setup>, ...version: Parameters<Gate['publish']>) => {
      gate.publish(...version)
      world.deployed = gate.list
    }
    const visit = async ({ pass }: ReturnType<typeof setup>, ...devices: Device[]) => {
      for (const device of devices) {
        await device.open(true)
        if (device.page?.asked) await device.answer(true)
        await device.close()
        pass(MINUTE)
      }
    }

    it('turns sync on after the name was declared while it was off: the PIN stays on its device', async () => {
      const all = setup()
      const { world, gate, phone, laptop } = all
      publish(all, false, 1)
      world.isPinSecret = true
      await change(all)
      expect(gate.all).toEqual([])
      publish(all, true, 0)
      await visit(all, laptop, phone, laptop)
      expect(gate.all.length).toBeGreaterThan(0)
      expect(gate.all.filter((s) => s.checksum.includes('pin'))).toEqual([])
      expect([phone.data?.pin, laptop.data?.pin]).toEqual(['phone', 'laptop'])
      expect(world.violations).toEqual([])
    })

    it('comes back after the page was removed: a device that keeps its data does not send the PIN', async () => {
      const all = setup()
      const { world, gate, phone, laptop } = all
      publish(all, true, 1)
      world.isPinSecret = true
      await change(all)
      gate.isSyncing = false
      gate.reset()
      publish(all, true, 0, true)
      await visit(all, phone, laptop)
      expect(gate.snapshots.length).toBeGreaterThan(0)
      expect(gate.all.filter((s) => s.checksum.includes('pin'))).toEqual([])
      expect([phone.data?.pin, laptop.data?.pin]).toEqual(['phone', 'laptop'])
      expect(world.violations).toEqual([])
    })

    it('takes the name off when it does not sync: the PINs become part of the shared data', async () => {
      const all = setup()
      const { world, gate, phone, laptop } = all
      publish(all, true, 1)
      await change(all)
      publish(all, false, 0)
      publish(all, true, 0)
      await visit(all, phone, laptop)
      // The hub deleted nothing, but the device that comes later gets the PIN of the other one. Its own is in the history.
      expect(laptop.data?.pin).toBe('phone')
      expect(gate.snapshots.filter((s) => s.checksum.includes('"pin":"laptop"'))).toHaveLength(1)
      expect(gate.inOrder()[0]?.checksum).toContain('"pin":"phone"')
      expect(gate.wipes).toBe(1)
      expect(world.violations).toEqual([])
    })
  })

  it('after a reset the data of the earlier page goes nowhere until the owner has answered', async () => {
    for (const keep of [true, false, null]) {
      const { world, pass, gate, phone, laptop } = setup()
      await phone.open(true)
      pass(MINUTE)
      await phone.edit()
      const edit = phone.data?.edit ?? ''
      await phone.close()
      gate.reset()
      await phone.open(true)
      await phone.idle(3)
      await phone.close()
      expect(gate.snapshots).toEqual([])
      await phone.open(true)
      expect(phone.page?.asked).toBe(true)
      if (keep !== null) await phone.answer(keep)
      await phone.close()
      pass(MINUTE)
      await laptop.open(true)
      expect(phone.data?.edit).toBe(keep === false ? SEED : edit)
      expect(laptop.data?.edit).toBe(keep ? edit : SEED)
      expect(world.violations).toEqual([])
    }
  })
})
