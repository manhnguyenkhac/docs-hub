// Random orders of open, edit, push, restore, crash and close on several devices, run through the real sync loop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncSnapshotInfo } from '../sync-protocol'
import { createSyncLoop, OPENING_MS, PREPARE_DEBOUNCE_MS, type SyncLoop } from './loop'
import { newSyncMeta, type PendingRestore, type SyncMeta } from './meta'
import type { UploadResult } from './transport'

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

/** `edit`: the last change by a user it contains; `rewrite`: what the app itself changed since. */
interface Data {
  edit: string
  rewrite: number
}

/** One random order each. A failure names its seed: put it here alone to look at it, or more of them to search. */
const SEEDS = Array.from({ length: 600 }, (_, i) => i + 1)
const START = Date.UTC(2026, 11, 1)
/** What the app creates on a device without data. */
const SEED = 'seed'
const HALF = 'half-written'
const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve()
}

class Gate {
  snapshots: (SyncSnapshotInfo & { data: Data })[] = []
  private readonly clock: () => number

  constructor(clock: () => number) {
    this.clock = clock
  }

  inOrder() {
    return this.snapshots.toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)
  }

  store(data: Data, createdAt: number, deviceId: string, baseVersion: number | null): UploadResult {
    const latest = this.inOrder()[0] ?? null
    const checksum = JSON.stringify(data)
    if (latest?.checksum === checksum) return { ok: true, id: latest.id, duplicate: true, previous: null }
    const id = this.snapshots.length + 1
    const capped = Math.min(createdAt, Math.max(this.clock(), (latest?.createdAt ?? 0) + 1))
    this.snapshots.push({ id, createdAt: capped, checksum, size: 1, chunks: 1, deviceId, baseVersion, data })
    return { ok: true, id, duplicate: false, previous: latest }
  }
}

class World {
  time = START
  gate = new Gate(() => this.time)
  log: string[] = []
  edits = 0
  /** The last change that takes part in "the newer one wins". */
  newest = SEED
  /** Some device had data before the first sync. Its age is unknown: it counts as changed when it is first sent. */
  hasOldData = false
  /**
   * Some data is of unknown age: a tab was killed or closed after an edit but before the gate answered, or somebody used
   * the page while sync was off. Such a change is kept like any other, but it may win or lose against its real order.
   */
  lostTheTime = false
  readonly random: () => number

  constructor(random: () => number) {
    this.random = random
  }

  chance(p: number) {
    return this.random() < p
  }
}

class Device {
  data: Data | null = null
  meta: SyncMeta = newSyncMeta()
  pending: PendingRestore | null = null
  page: { loop: SyncLoop; openedAt: number; used: boolean; contact: boolean; untimed: boolean; off: boolean } | null =
    null

  readonly world: World
  readonly name: string
  readonly skew: number
  /** The app rewrites its data whenever it starts. */
  readonly restless: boolean
  /** How often a step fails, loses its answer or ends with the tab being killed. */
  trouble: number
  /** Set while an edit and its time are being saved; see edit(). */
  private steady = false

  constructor(world: World, name: string, skew: number, restless: boolean, trouble: number) {
    this.world = world
    this.name = name
    this.skew = skew
    this.restless = restless
    this.trouble = trouble
  }

  private say(text: string) {
    this.world.log.push(`${Math.round((this.world.time - START) / 1000)}s ${this.name} ${text}`)
  }

  private hold(restore: PendingRestore | null): void {
    this.pending = restore
  }

  /** What sync.js does before the app runs. A crash leaves the storage half-written, and the record in place. */
  private finishRestore() {
    const { pending, world } = this
    if (!pending) return true
    const next = world.gate.snapshots.find((s) => s.id === pending.id)
    if (!next) throw new Error('restored a snapshot the gate never had')
    const before = this.data
    const kept = world.gate.snapshots.some((s) => s.data.edit === before?.edit)
    if (before && before.edit !== SEED && before.edit !== HALF && !kept) {
      throw new Error(`${this.name} overwrites ${before.edit}, which is nowhere else`)
    }
    if (world.chance(this.trouble)) {
      this.say('crashes while the restore is written')
      this.data = { edit: HALF, rewrite: 0 }
      return false
    }
    this.data = next.data
    this.pending = null
    Object.assign(this.meta, {
      lastPushed: { checksum: next.checksum, id: next.id },
      baseVersion: next.id,
      baseCreatedAt: next.createdAt,
      changedAt: null,
      restored: { ok: true, conflict: pending.conflict },
    })
    this.say(`restored ${next.data.edit} (#${next.id})`)
    return true
  }

  async open(online: boolean) {
    if (this.page || !this.finishRestore()) return
    const { world } = this
    const startedEmpty = this.data === null
    const page = { openedAt: world.time, used: false, contact: false, untimed: false, off: false } as NonNullable<
      Device['page']
    >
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
    page.loop = createSyncLoop({
      prepare: (gen) =>
        step(() => {
          if (this.pending) throw new Error('a restore is not finished')
          const checksum = JSON.stringify(this.data)
          return { gen, createdAt: 0, size: 1, checksum, chunks: [new Uint8Array(1)], chunkChecksums: [] }
        }),
      upload: (snap, { deviceId, baseVersion }, reason) =>
        step((): UploadResult => {
          const data = JSON.parse(snap.checksum) as Data
          if (data.edit === HALF) throw new Error('pushes half-written data')
          if (world.chance(this.trouble)) return { ok: false, status: 0, disable: false }
          const result = world.gate.store(data, snap.createdAt, deviceId, baseVersion)
          this.say(`pushes ${data.edit} (${reason}) as #${result.ok && result.id}`)
          // Stored, but the answer is lost.
          return world.chance(this.trouble) ? { ok: false, status: 0, disable: false } : result
        }),
      download: () =>
        step(() => {
          if (world.chance(this.trouble)) throw new Error('download failed')
          return [new Uint8Array(1)]
        }),
      loadMeta: () => step(() => structuredClone(this.meta)),
      updateMeta: (change) => step(() => void Object.assign(this.meta, change(structuredClone(this.meta)))),
      stageRestore: (restore) => step(() => this.hold(restore)),
      cancelRestore: () => step(() => this.hold(null)),
      reloadToRestore: () => {
        this.page = null
      },
      startedEmpty: async () => startedEmpty,
      userActive: () => page.used,
      sinceOpen: () => world.time - page.openedAt,
      notify: () => {},
      localStorageChanged: () => false,
      isVisible: () => true,
      now: () => world.time + this.skew,
      emit: () => {},
    })
    this.page = page
    this.say(online ? 'opens' : 'opens offline')
    // sync.js runs before the app, which creates its first data a moment later.
    await settle()
    if (!alive()) return
    if (!this.data) this.data = { edit: SEED, rewrite: 0 }
    if (startedEmpty) page.loop.markDirty()
    if (this.restless) this.rewrite()
    if (world.chance(0.15)) await this.edit()
    if (online && world.chance(0.1)) {
      this.say('sees no sync in this visit')
      page.loop.disable()
      // Whether the user changes anything from now on, and when, is not known.
      world.lostTheTime = true
      page.off = true
      page.contact = true
      await settle()
    } else if (online) await this.contact()
    else if (alive()) void page.loop.offline()
    await settle()
    page.untimed = false
    // The restore begins with a reload, and the app comes back by itself.
    if (this.pending && !this.page && !world.chance(this.trouble)) await this.open(online)
  }

  async contact() {
    const { page, world } = this
    if (!page || page.contact) return
    page.contact = true
    const history = world.gate.inOrder()
    void page.loop.start({ enabled: true, skew: -this.skew, hubPage: null, latest: history[0] ?? null, history })
    await settle()
    page.untimed = false
  }

  private rewrite() {
    if (!this.page || !this.data) return
    this.data = { ...this.data, rewrite: Math.floor(this.world.random() * 1e9) }
    this.page.loop.markDirty()
  }

  /**
   * The time of a change is saved at once, and exactly 2 s after the last one. A browser that is killed before that keeps
   * the change (it still reaches the history), but not its time, so it may lose to an older one: not tried here.
   */
  async edit() {
    const { page, world } = this
    if (!page) return
    const edit = `${this.name}${++world.edits}`
    this.data = { edit, rewrite: 0 }
    page.used = true
    if (page.off) {
      this.say(`edits unseen: ${edit}`)
      return
    }
    this.steady = true
    page.loop.markDirty()
    const opening = !page.contact && world.time - page.openedAt < OPENING_MS
    this.say(`edits: ${edit}${opening ? ' (while opening)' : ''}`)
    page.untimed = opening
    if (opening) world.newest = '?'
    else world.newest = edit
    await settle()
    await vi.advanceTimersByTimeAsync(PREPARE_DEBOUNCE_MS)
    await settle()
    this.steady = false
  }

  async hide() {
    void this.page?.loop.flush('hidden')
    await settle()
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
}

async function run(seed: number) {
  const random = randomOf(seed)
  const world = new World(random)
  const DAY = 86_400_000
  const trouble = [0, 0.03, 0.12][seed % 3] ?? 0
  const devices = ['A', 'B', 'C'].slice(0, 2 + (seed % 2)).map((name) => {
    const skew = [0, DAY, -DAY, 5_000][Math.floor(random() * 4)] ?? 0
    const device = new Device(world, name, skew, world.chance(0.3), trouble)
    if (seed % 5 === 0 && world.chance(0.5)) {
      device.data = { edit: `old-${name}`, rewrite: 0 }
      world.hasOldData = true
    }
    return device
  })
  try {
    for (let i = 0; i < 30; i++) {
      world.time += 1_000 + Math.floor(random() * 30_000)
      const device = devices[Math.floor(random() * devices.length)] as Device
      const action = random()
      if (!device.page) await device.open(world.chance(0.8))
      else if (action < 0.4) await device.edit()
      else if (action < 0.65) await device.hide()
      else if (action < 0.8) await device.contact()
      else await device.close()
      await settle()
    }
    // Everything works again; every device is closed and opened until all have met.
    const calm = devices.map((d) => Object.assign(d, { trouble: 0 }))
    for (let round = 0; round < 3; round++) {
      for (const device of calm) {
        world.time += 60_000
        await device.close()
        vi.spyOn(world, 'chance').mockReturnValue(false)
        await device.open(true)
        await settle()
        await device.close()
        vi.restoreAllMocks()
      }
    }
    const shown = devices.map((d) => d.data?.edit)
    expect(new Set(shown).size, `devices show ${shown.join(', ')}`).toBe(1)
    if (world.hasOldData) expect(shown[0], 'data of unknown age beats what the app created').not.toBe(SEED)
    else if (world.newest !== '?' && !world.lostTheTime) expect(shown[0], 'the newest change wins').toBe(world.newest)
  } catch (error) {
    throw new Error(`seed ${seed}: ${(error as Error).message}\n${world.log.join('\n')}`)
  }
}

describe('several devices in random order', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('never loses a change, never pushes half-written data, and all devices end with the newest change', async () => {
    const failures: string[] = []
    for (const seed of SEEDS) await run(seed).catch((error: Error) => failures.push(error.message))
    expect(failures.length, failures.slice(0, 3).join('\n\n')).toBe(0)
  }, 120_000)
})
