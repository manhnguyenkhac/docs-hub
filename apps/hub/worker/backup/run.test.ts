import { env } from 'cloudflare:workers'
import { createDb, eq, kvCache, pageAccess, pages, shareLinks, syncChunks, syncSnapshots } from '@docs-hub/db'
import { BACKUP_PROGRESS_KEY, type SnapshotManifest, sha256Hex } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SYNC_CHUNK_MAX_BYTES, SYNC_MAX_CHUNKS } from '../../../gate/src/sync-protocol.ts'
import { GitHubAppConfigError } from '../github/errors.ts'
import { createFakeContentRepo, type FakeContentRepo } from '../test/fake-content-repo.ts'
import { seedPage } from '../test/hub-client.ts'
import { addSnapshot, payloadOf, rowsOf } from '../test/snapshots.ts'
import { type BackupRepo, BackupRepoError, createGitHubBackupRepo, parseBackupRepoEnv } from './backup-repo.ts'
import { MAX_TRIES, runBackup } from './run.ts'
import { BACKUP_INTERVAL_MS, BACKUP_PAGE_PREFIX } from './snapshots.ts'

const db = createDb(env.DB)
/** 08:00 in Vietnam; the next 227 runs are not the daily one for access.json. */
const START = Date.parse('2026-12-13T01:00:00Z')
const ACCESS_RUN = Date.parse('2026-12-13T20:00:00Z')
const RUN_MS = 5 * 60 * 1000
const RUNS_PER_DAY = 288
const DAY_MS = RUNS_PER_DAY * RUN_MS
/** When a page whose last copy began at START may be copied again. */
const LATER = START + BACKUP_INTERVAL_MS
/** Bytes of a payload that the gate stores in three rows. */
const THREE_CHUNKS = 2.5 * SYNC_CHUNK_MAX_BYTES
const at = (minutes: number) => new Date(START + minutes * 60_000)

let github: FakeContentRepo
let repo: BackupRepo

const useRepo = (options: { empty?: boolean; public?: boolean } = {}) => {
  github = createFakeContentRepo({ owner: 'owner-test', name: 'docs-hub-backup' }, options)
  repo = createGitHubBackupRepo({ request: github.request }, github.repoName)
}

beforeEach(async () => {
  const tables = [pages, pageAccess, shareLinks, syncSnapshots, syncChunks, kvCache]
  for (const table of tables) await db.delete(table)
  useRepo()
})

afterEach(() => {
  vi.restoreAllMocks()
})

const run = (scheduledTime = START, now = scheduledTime) => runBackup(db, repo, scheduledTime, now)

/** Runs until nothing is left; returns how many runs did something. */
async function runAll(now = START): Promise<number> {
  for (let runs = 0; runs < 80; runs++) if ((await run(now)) === null) return runs
  throw new Error('still busy after 80 runs')
}

const backedUpAt = async (id: number) =>
  (await db.select({ at: syncSnapshots.backedUpAt }).from(syncSnapshots).where(eq(syncSnapshots.id, id)))[0]?.at ?? null
const progressRow = async () => (await db.select().from(kvCache).where(eq(kvCache.key, BACKUP_PROGRESS_KEY)))[0] ?? null
const progress = async () => {
  const row = await progressRow()
  return row && (JSON.parse(row.value) as { snapshotId: number; blobs: string[]; tries: number })
}
/** What outlives the snapshots of each page: [times, when the row expires]. */
const pageTimes = async () =>
  Object.fromEntries(
    (await db.select().from(kvCache))
      .filter(({ key }) => key.startsWith(BACKUP_PAGE_PREFIX))
      .map(({ key, value, expiresAt }) => [key.slice(BACKUP_PAGE_PREFIX.length), [JSON.parse(value), expiresAt]]),
  )
const setBegun = (slug: string, time: Date) =>
  db.insert(kvCache).values({ key: BACKUP_PAGE_PREFIX + slug, value: JSON.stringify({ begunAt: time.getTime() }) })
const removeSnapshot = (id: number) =>
  db.batch([
    db.delete(syncSnapshots).where(eq(syncSnapshots.id, id)),
    db.delete(syncChunks).where(eq(syncChunks.snapshotId, id)),
  ])

/** What a person restoring by hand gets: manifest.json and its files joined in order. */
function restore(slug: string, commit?: string): { manifest: SnapshotManifest; payload: string; names: string[] } {
  const files = github.files(commit)
  const folder = `snapshots/${slug}/latest/`
  const manifest = JSON.parse(files[`${folder}manifest.json`] ?? 'null') as SnapshotManifest
  const names = Object.keys(files)
    .filter((path) => path.startsWith(folder))
    .map((path) => path.slice(folder.length))
  return { manifest, payload: manifest.files.map((name) => files[folder + name]).join(''), names }
}

// A run copies one row of sync_chunks and a download request reads one, each with 10 ms of CPU (D-14). Larger rows must be
// measured first (npm run measure:cpu).
it('a row of the gate is small enough for one run', () => {
  expect(SYNC_CHUNK_MAX_BYTES).toBeLessThanOrEqual(250_000)
})

describe('a snapshot', () => {
  it('reaches the repo in one run and commit when it is small', async () => {
    const payload = payloadOf(20_000)
    const id = await addSnapshot(db, 'so-tay', payload, at(0))
    const before = await repo.tip()

    expect(await run()).toMatch(/^so-tay snapshot \d+ at [0-9a-f]{7}$/)

    const { manifest, payload: copy, names } = restore('so-tay')
    expect(copy).toBe(payload)
    expect(names).toEqual(['manifest.json', 'payload-001.txt'])
    expect(manifest).toEqual({
      slug: 'so-tay',
      id,
      createdAt: new Date(START - 5000).toISOString(),
      size: new TextEncoder().encode(payload).byteLength,
      checksum: await sha256Hex(payload),
      deviceId: '0c0f0e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00',
      payloadVersion: 1,
      files: ['payload-001.txt'],
    })
    expect(github.commit(github.headSha)).toMatchObject({ message: 'backup: so-tay', parents: [before.commit] })
    expect(await backedUpAt(id)).toEqual(new Date(START))
    expect(await pageTimes()).toEqual({ 'so-tay': [{ begunAt: START, doneAt: START }, null] })
    expect(await progress()).toBeNull()
  })

  it('of 20 MB takes one chunk per run, and a change that just missed it is committed within a day', {
    timeout: 240_000,
  }, async () => {
    const payload = payloadOf(19_990_000)
    const next = payloadOf(19_990_000, 'sửa sau')
    for (const text of [payload, next]) {
      expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(20_000_000)
    }
    const id = await addSnapshot(db, 'so-tay', payload, at(0))
    const first = (await repo.tip()).commit
    // The run for access.json falls into the second copy.
    const begin = ACCESS_RUN - 100 * RUN_MS
    const uploads: string[] = []
    const uploadText = repo.uploadText
    repo.uploadText = (text) => {
      uploads.push(text)
      return uploadText(text)
    }

    let nextId = 0
    let runs = 0
    let mostCalls = 0
    while ((await backedUpAt(id)) === null) {
      expect(github.headSha).toBe(first)
      const before = github.requests.length
      await run(begin + runs * RUN_MS)
      mostCalls = Math.max(mostCalls, github.requests.length - before)
      runs += 1
      // The worst moment for a change: this copy is of the data before it.
      if (runs === 1) nextId = await addSnapshot(db, 'so-tay', next, new Date(begin + 1000))
    }

    const { manifest, payload: copy } = restore('so-tay')
    expect(await sha256Hex(copy)).toBe(manifest.checksum)
    expect(copy === payload).toBe(true)
    expect(github.commit(github.headSha).parents).toEqual([first])
    expect(uploads).toHaveLength(runs)
    const rows = rowsOf(payload)
    expect(uploads.every((text, i) => text === rows[i])).toBe(true)
    expect(runs).toBeLessThanOrEqual(SYNC_MAX_CHUNKS)
    // The repo, the blob, main, two trees, the commit and the move of main.
    expect(mostCalls).toBe(7)

    const firstRuns = runs
    while ((await backedUpAt(nextId)) === null && runs < RUNS_PER_DAY) {
      await run(begin + runs * RUN_MS)
      runs += 1
    }
    // It waited for the copy before it, its own and the run for access.json, and that is all.
    expect(runs).toBe(2 * firstRuns + 1)
    expect((await backedUpAt(nextId))?.getTime()).toBeLessThan(begin + DAY_MS)
    expect(restore('so-tay').payload === next).toBe(true)
    expect(github.files()['access.json']).toBeDefined()
  })

  it('of a page in constant use is committed every six hours, four times a day', { timeout: 30_000 }, async () => {
    const commits: number[] = []
    const changed = () => addSnapshot(db, 'ban-ron', payloadOf(100, `lần ${commits.length}`), at(commits.length))
    await changed()
    for (let i = 0; i < RUNS_PER_DAY; i++) {
      if (!(await run(START + i * RUN_MS))?.startsWith('ban-ron')) continue
      commits.push(i)
      // Its next change is there at once, so one is always waiting.
      await changed()
    }
    expect(commits).toEqual([0, 72, 144, 216])
  })

  it('says whose page it was, when the page is in the catalog', async () => {
    await seedPage(db, 'cua-khach', { customer: 'Khách A' })
    await seedPage(db, 'cua-toi')
    for (const slug of ['cua-khach', 'cua-toi', 'so-tay']) await addSnapshot(db, slug, payloadOf(100, slug), at(0))
    await runAll()
    expect(restore('cua-khach').manifest.customer).toBe('Khách A')
    expect(restore('cua-toi').manifest.customer).toBeNull()
    expect(restore('so-tay').manifest).not.toHaveProperty('customer')
  })

  it('that nobody has edited says so in its manifest instead of a date', async () => {
    await addSnapshot(db, 'so-tay', payloadOf(100), at(0), { createdAt: new Date(1) })
    await run()
    expect(restore('so-tay').manifest.createdAt).toBe('chưa ai sửa')
    expect(JSON.stringify(github.files())).not.toContain('1970')
  })

  it('that lost a conflict never replaces the latest, although it was uploaded after it', async () => {
    const winner = await addSnapshot(db, 'so-tay', payloadOf(100, 'bản thắng'), at(10))
    const loser = await addSnapshot(db, 'so-tay', payloadOf(100, 'bản thua'), at(11), { createdAt: at(5) })

    expect(await runAll()).toBe(1)

    expect(restore('so-tay')).toMatchObject({ manifest: { id: winner }, payload: payloadOf(100, 'bản thắng') })
    expect(await backedUpAt(loser)).toBeNull()
  })

  it('is the later one of two with the same time of change', async () => {
    const same = { createdAt: at(0) }
    await addSnapshot(db, 'so-tay', payloadOf(100, 'trước'), at(2), same)
    const id = await addSnapshot(db, 'so-tay', payloadOf(100, 'sau'), at(1), same)
    expect(await runAll()).toBe(1)
    expect(restore('so-tay').manifest.id).toBe(id)
  })

  it('keeps a byte order mark where one of its chunks begins', async () => {
    const payload = `${'x'.repeat(SYNC_CHUNK_MAX_BYTES)}\uFEFFy`
    expect(rowsOf(payload)[1]).toBe('\uFEFFy')
    await addSnapshot(db, 'so-tay', payload, at(0))
    await runAll()
    expect(restore('so-tay').names).toHaveLength(3)
    expect(restore('so-tay').payload === payload).toBe(true)
  })

  it('that is not complete, already backed up or not the latest is left alone', async () => {
    const old = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(0))
    await addSnapshot(db, 'so-tay', payloadOf(100, 'mới'), at(1), { backedUpAt: at(2) })
    await addSnapshot(db, 'so-tay', payloadOf(100, 'dở dang'), at(3), { completedAt: null })
    const rows = async () =>
      JSON.stringify(await db.batch([db.select().from(syncSnapshots), db.select().from(kvCache)]))
    const before = await rows()

    expect(await run()).toBeNull()

    expect(github.requests).toEqual([])
    expect(await rows()).toBe(before)
    expect(await backedUpAt(old)).toBeNull()
  })

  it('with a missing row does not hold up the other pages', async () => {
    const broken = await addSnapshot(db, 'hong', payloadOf(100), at(0), { chunkCount: 2 })
    await addSnapshot(db, 'so-tay', payloadOf(100), at(1))
    expect(await run()).toMatch(/^so-tay/)
    expect(await run()).toBeNull()
    expect(await backedUpAt(broken)).toBeNull()
  })

  it('replaces the files of a longer one, which stays in the history', async () => {
    const long = payloadOf(900_000, 'dài')
    const short = payloadOf(1000, 'ngắn')
    await addSnapshot(db, 'so-tay', long, at(0))
    await runAll()
    const older = github.headSha
    expect(restore('so-tay').names.length).toBeGreaterThan(2)

    await addSnapshot(db, 'so-tay', short, at(1))
    await runAll(LATER)

    expect(restore('so-tay')).toMatchObject({ payload: short, names: ['manifest.json', 'payload-001.txt'] })
    expect(restore('so-tay', older).payload).toBe(long)
    expect(github.files()['README.md']).toBeDefined()
  })
})

it('serves the page whose last copy began the longest ago first', async () => {
  await setBegun('a', at(-1000))
  await addSnapshot(db, 'a', payloadOf(100, 'a'), at(10))
  await setBegun('b', at(-2000))
  await addSnapshot(db, 'b', payloadOf(100, 'b'), at(20))
  await addSnapshot(db, 'c', payloadOf(100, 'c'), at(30))
  const order = [await run(), await run(), await run(), await run()]
  expect(order.map((done) => done?.split(' ')[0])).toEqual(['c', 'b', 'a', undefined])
})

it('a page in constant use does not starve the others once the gate has pruned its backed-up snapshots', async () => {
  await addSnapshot(db, 'it-dung', payloadOf(100), at(0))
  await run(START)
  await addSnapshot(db, 'ban-ron', payloadOf(100), at(0))
  await run(START + RUN_MS)
  // Newer than every snapshot of the busy page, so only the time of the last copies puts it first.
  const waiting = await addSnapshot(db, 'it-dung', payloadOf(100, 'đổi một lần'), at(100))
  // Both may be copied again.
  const later = LATER + RUN_MS

  const order: string[] = []
  for (let i = 1; i <= 3; i++) {
    // Before every run the busy page has a new snapshot, and the gate keeps only that one.
    const old = await db.select({ id: syncSnapshots.id }).from(syncSnapshots).where(eq(syncSnapshots.slug, 'ban-ron'))
    await addSnapshot(db, 'ban-ron', payloadOf(100, `lần ${i}`), at(1 + i))
    for (const { id } of old) await removeSnapshot(id)
    order.push((await run(later + i * RUN_MS))?.split(' ')[0] ?? '')
  }

  expect(order).toEqual(['it-dung', 'ban-ron', ''])
  expect(await backedUpAt(waiting)).not.toBeNull()
})

it('a page whose snapshots are pruned before their copy ends does not starve the others', async () => {
  let pruned = await addSnapshot(db, 'ban-ron', payloadOf(THREE_CHUNKS), at(0))
  await run()
  const waiting = await addSnapshot(db, 'it-dung', payloadOf(100), at(100))
  for (let i = 1; i <= 2; i++) {
    const newer = await addSnapshot(db, 'ban-ron', payloadOf(THREE_CHUNKS, `lần ${i}`), at(1 + i))
    await removeSnapshot(pruned)
    pruned = newer
    await run(START + i * BACKUP_INTERVAL_MS)
  }
  expect(await backedUpAt(waiting)).not.toBeNull()
})

it('a snapshot that fails every run is given up after a while, so the others get their turn', async () => {
  const broken = await addSnapshot(db, 'hong', payloadOf(100, 'GitHub không nhận'), at(0))
  const waiting = await addSnapshot(db, 'so-tay', payloadOf(100), at(1))
  const upload = repo.uploadText
  repo.uploadText = async (text) => {
    if (text.includes('GitHub không nhận')) throw new Error('refused')
    return upload(text)
  }

  for (let i = 0; i < MAX_TRIES; i++) await expect(run(START + i * RUN_MS)).rejects.toThrow('refused')
  expect(await run(START + MAX_TRIES * RUN_MS)).toBe(`hong snapshot ${broken} given up after ${MAX_TRIES} tries`)
  expect(await run(START + (MAX_TRIES + 1) * RUN_MS)).toMatch(/^so-tay snapshot \d+ at /)

  expect(await backedUpAt(waiting)).not.toBeNull()
  // It is tried again after the interval.
  expect(await run(LATER - RUN_MS)).toBeNull()
  await expect(run(LATER)).rejects.toThrow('refused')
})

describe('a copy that takes several runs', () => {
  const large = payloadOf(THREE_CHUNKS, 'lớn')
  let id: number

  beforeEach(async () => {
    id = await addSnapshot(db, 'so-tay', large, at(0))
    await run()
    await run()
    expect((await progress())?.blobs).toHaveLength(2)
  })

  it('finishes when a newer snapshot arrives, then copies that one', async () => {
    const newer = payloadOf(1000, 'mới hơn')
    const newerId = await addSnapshot(db, 'so-tay', newer, at(1))
    await run()
    expect(await backedUpAt(id)).not.toBeNull()
    expect(restore('so-tay').payload).toBe(large)
    const first = github.headSha

    await run(LATER)
    expect(await backedUpAt(newerId)).not.toBeNull()
    expect(restore('so-tay').payload).toBe(newer)
    expect(github.commit(github.headSha).parents).toEqual([first])
    expect(await run(LATER)).toBeNull()
  })

  it('starts over with the latest snapshot when its own was pruned', async () => {
    const newer = payloadOf(2 * THREE_CHUNKS, 'mới hơn')
    await addSnapshot(db, 'so-tay', newer, at(1))
    await removeSnapshot(id)
    await runAll(LATER)
    expect(restore('so-tay').payload === newer).toBe(true)
  })

  it('stops when the page and its snapshots were deleted', async () => {
    await removeSnapshot(id)
    const head = github.headSha
    expect(await run()).toBeNull()
    expect(github.headSha).toBe(head)
  })

  /** Runs other work while this run's chunk is on its way to GitHub. */
  const runHeldUp = (meanwhile: () => Promise<unknown>) => {
    const uploadText = async (text: string) => {
      const sha = await repo.uploadText(text)
      await meanwhile()
      return sha
    }
    return runBackup(db, { ...repo, uploadText }, START, START)
  }

  it('never goes over a newer backup when its last run was held up', async () => {
    const newer = payloadOf(1000, 'mới hơn')
    let head = ''
    const done = await runHeldUp(async () => {
      expect(await runAll()).toBe(1)
      await addSnapshot(db, 'so-tay', newer, at(1))
      expect(await runAll(LATER)).toBe(1)
      head = github.headSha
    })
    expect(done).toBe(`so-tay snapshot ${id} is done or gone, not committed`)
    expect(github.headSha).toBe(head)
    expect(restore('so-tay').payload).toBe(newer)
  })

  it('does not commit the data of a page that was deleted during its last run', async () => {
    const head = github.headSha
    const done = await runHeldUp(async () => {
      await removeSnapshot(id)
      await db.delete(kvCache)
    })
    expect(done).toBe(`so-tay snapshot ${id} is done or gone, not committed`)
    expect(github.headSha).toBe(head)
    expect(await pageTimes()).toEqual({})
  })

  it('does not commit a snapshot that went away while the commit was made, or while another one got in first', async () => {
    const createCommit: BackupRepo['createCommit'] = async (...args) => {
      const sha = await repo.createCommit(...args)
      await removeSnapshot(id)
      return sha
    }
    const head = github.headSha
    const gone = `so-tay snapshot ${id} is done or gone, not committed`
    expect(await runBackup(db, { ...repo, createCommit }, START, START)).toBe(gone)
    expect(github.headSha).toBe(head)

    const next = await addSnapshot(db, 'so-tay', payloadOf(1000, 'sau đó'), at(1))
    github.beforeRefUpdate(async () => {
      await removeSnapshot(next)
      await github.pushOtherEntry('ghi-chu.txt', 'file')
    })
    expect(await run(LATER)).toBe(`so-tay snapshot ${next} is done or gone, not committed`)
    expect(Object.keys(github.files()).some((path) => path.startsWith('snapshots/'))).toBe(false)
  })

  it('leaves no backup time behind when the page was deleted at the very end', async () => {
    github.beforeRefUpdate(async () => {
      await removeSnapshot(id)
      await db.delete(kvCache)
    })
    expect(await run()).toMatch(/^so-tay snapshot \d+ at /)
    expect(await pageTimes()).toEqual({})
    expect(await progress()).toBeNull()
  })

  it('is not given up while GitHub is down altogether', async () => {
    for (let i = 0; i <= MAX_TRIES; i++) {
      github.failNext(503)
      await expect(run()).rejects.toThrow('GitHub GET /repos/{owner}/{repo} returned 503')
    }
    expect(await progress()).toMatchObject({ tries: 0, blobs: [expect.any(String), expect.any(String)] })
    expect(await runAll()).toBe(1)
  })

  it('starts over when its progress was saved in another form', async () => {
    await db
      .update(kvCache)
      .set({ value: JSON.stringify({ snapshotId: id, chunk: 1 }) })
      .where(eq(kvCache.key, BACKUP_PROGRESS_KEY))
    await expect(run()).rejects.toThrow('Unreadable backup progress')
    expect(await progress()).toBeNull()
    expect(await runAll(LATER)).toBe(3)
    expect(restore('so-tay').payload === large).toBe(true)
  })

  it('resumes with the same chunk after a failed upload', async () => {
    github.failNext(502, { on: 'POST /repos/owner-test/docs-hub-backup/git/blobs' })
    await expect(run()).rejects.toThrow('GitHub POST /repos/{owner}/{repo}/git/blobs returned 502')
    expect((await progress())?.blobs).toHaveLength(2)
    expect(await runAll()).toBe(1)
    expect(restore('so-tay').payload === large).toBe(true)
  })

  it.each([
    ['the trees', 'POST /repos/owner-test/docs-hub-backup/git/trees'],
    ['the commit', 'POST /repos/owner-test/docs-hub-backup/git/commits'],
    ['the move of main', 'PATCH /repos/owner-test/docs-hub-backup/git/refs'],
  ])('commits in the next run when GitHub failed at %s', async (_step, on) => {
    const head = github.headSha
    github.failNext(500, { on })
    await expect(run()).rejects.toThrow('returned 500')
    expect(github.headSha).toBe(head)
    expect(await backedUpAt(id)).toBeNull()
    expect(await runAll()).toBe(1)
    expect(restore('so-tay').payload === large).toBe(true)
    expect(github.commit(github.headSha).parents).toEqual([head])
  })

  it('only marks the snapshot when the commit was made but not noted', async () => {
    const saved = await progressRow()
    await run()
    const head = github.headSha
    await db.update(syncSnapshots).set({ backedUpAt: null }).where(eq(syncSnapshots.id, id))
    if (saved) await db.insert(kvCache).values(saved)

    expect(await run()).toMatch(/was already there$/)
    expect(github.headSha).toBe(head)
    expect(await backedUpAt(id)).not.toBeNull()
  })

  it('copies everything again when GitHub no longer has an earlier blob', async () => {
    const saved = await progressRow()
    const lost = { ...(await progress()), blobs: ['a'.repeat(40), 'b'.repeat(40)] }
    await db
      .update(kvCache)
      .set({ value: JSON.stringify(lost) })
      .where(eq(kvCache.key, BACKUP_PROGRESS_KEY))
    await expect(run()).rejects.toThrow('returned 422')
    expect(await progress()).toBeNull()
    expect(await runAll(LATER)).toBe(3)
    expect(restore('so-tay').payload === large).toBe(true)
    expect(saved?.expiresAt?.getTime()).toBeGreaterThan(START)
  })

  it('keeps a commit someone else made meanwhile', async () => {
    let pushed = false
    github.beforeRefUpdate(async () => {
      if (pushed) return
      pushed = true
      await github.pushOtherEntry('ghi-chu.txt', 'file')
    })
    await run()
    expect(restore('so-tay').payload === large).toBe(true)
    expect(github.files()['pages/ghi-chu.txt']).toBe('x')
  })
})

it.each([
  ['the check of the repo', 1, 'GET', ''],
  ['the upload', 1, 'POST', '/git/blobs'],
  ['the move of main', 2, 'PATCH', '/git/refs/heads/main'],
])(
  'a run held up at %s leaves the copy that others have begun since alone',
  async (_step, runsBefore, method, path) => {
    const first = await addSnapshot(db, 'so-tay', payloadOf(THREE_CHUNKS), at(0))
    for (let i = 0; i < runsBefore; i++) await run()
    const other = payloadOf(THREE_CHUNKS, 'trang khác')

    const request: FakeContentRepo['request'] = async (url, init) => {
      const here = url === `/repos/owner-test/docs-hub-backup${path}` && (init?.method ?? 'GET') === method
      if (here && (await backedUpAt(first)) === null) {
        for (let i = runsBefore; i < 3; i++) await run()
        expect(await backedUpAt(first)).not.toBeNull()
        await addSnapshot(db, 'trang-khac', other, at(1))
        for (let i = 0; i < 2; i++) await run()
      }
      return github.request(url, init)
    }
    await runBackup(db, createGitHubBackupRepo({ request }, github.repoName), START, START)

    expect((await progress())?.blobs).toHaveLength(2)
    expect(await run()).toMatch(/^trang-khac snapshot \d+ at /)
    expect(restore('trang-khac').payload === other).toBe(true)
    expect(await run()).toBeNull()
  },
)

it.each([BACKUP_PROGRESS_KEY, `${BACKUP_PAGE_PREFIX}so-tay`])(
  'a value of %s that is not JSON counts as none',
  async (key) => {
    await db.insert(kvCache).values({ key, value: 'not JSON' })
    await addSnapshot(db, 'so-tay', payloadOf(THREE_CHUNKS), at(0))
    await addSnapshot(db, 'trang-khac', payloadOf(100), at(1))
    expect(await runAll()).toBe(4)
    expect(await pageTimes()).toEqual({
      'so-tay': [{ begunAt: START, doneAt: START }, null],
      'trang-khac': [{ begunAt: START, doneAt: START }, null],
    })
  },
)

describe('access.json', () => {
  const read = () => JSON.parse(github.files()['access.json'] ?? 'null')

  beforeEach(async () => {
    await seedPage(db, 'cai-dat')
    await seedPage(db, 'so-tay')
    await db.insert(pageAccess).values({
      slug: 'cai-dat',
      visibility: 'link',
      passwordHash: 'secret-hash',
      passwordSalt: 'secret-salt',
      credVersion: 7,
    })
    await db.insert(shareLinks).values([
      { slug: 'cai-dat', tokenHash: 'secret-token-1', label: 'Anh An', expiresAt: at(9000) },
      { slug: 'cai-dat', tokenHash: 'secret-token-2', label: 'Đã thu hồi', expiresAt: at(9000), revokedAt: at(0) },
    ])
  })

  it('holds the access level and links of every page without any secret', async () => {
    expect(await run(ACCESS_RUN)).toMatch(/^access\.json at [0-9a-f]{7}$/)
    expect(read()).toEqual({
      pages: [
        {
          slug: 'cai-dat',
          visibility: 'link',
          hasPassword: true,
          links: [{ label: 'Anh An', expiresAt: at(9000).toISOString() }],
        },
        { slug: 'so-tay', visibility: 'private', hasPassword: false, links: [] },
      ],
    })
    expect(github.files()['access.json']).not.toMatch(/secret|cred|hash|salt/i)
    expect(github.commit(github.headSha).message).toBe('backup: access.json')
  })

  it('belongs to the run planned for it, even when that one starts late', async () => {
    await addSnapshot(db, 'so-tay', payloadOf(100), at(0))
    expect(await run(ACCESS_RUN, ACCESS_RUN + 6 * 60_000)).toMatch(/^access\.json/)
    expect(await run(ACCESS_RUN + RUN_MS, ACCESS_RUN + 6 * 60_000)).toMatch(/^so-tay/)
  })

  it('is written in one run a day, and only when it changed', { timeout: 30_000 }, async () => {
    const runs = Array.from({ length: RUNS_PER_DAY }, (_, i) => START + i * RUN_MS)
    const results: (string | null)[] = []
    for (const now of runs) results.push(await run(now))
    expect(results.filter(Boolean)).toHaveLength(1)
    const head = github.headSha

    const nextDay = ACCESS_RUN + 24 * 60 * 60 * 1000
    await db.update(shareLinks).set({ useCount: 5, lastUsedAt: at(100) })
    expect(await run(nextDay)).toBeNull()
    expect(github.headSha).toBe(head)

    await db.update(pageAccess).set({ visibility: 'private' })
    expect(await run(nextDay)).not.toBeNull()
    expect(read().pages[0].visibility).toBe('private')
  })
})

it('a repo that is not private gets nothing', async () => {
  useRepo({ public: true, empty: true })
  await addSnapshot(db, 'so-tay', payloadOf(100), at(0))
  for (const now of [START, ACCESS_RUN]) {
    await expect(run(now)).rejects.toThrow(new BackupRepoError('GITHUB_BACKUP_REPO is not a private repo'))
  }
  expect(new Set(github.requests)).toEqual(new Set(['/repos/owner-test/docs-hub-backup']))
  expect(github.headSha).toBe('')
})

describe('an empty backup repo', () => {
  beforeEach(() => useRepo({ empty: true }))

  it('gets its first commit with the first snapshot', async () => {
    const payload = payloadOf(900_000)
    await addSnapshot(db, 'so-tay', payload, at(0))
    await runAll()
    expect(restore('so-tay').payload === payload).toBe(true)
    expect(github.files()['README.md']).toContain('sha256sum payload.json')
    const { parents } = github.commit(github.headSha)
    expect(parents).toHaveLength(1)
    expect(github.commit(parents[0] ?? '').parents).toEqual([])
  })

  it('gets its first commit with access.json', async () => {
    await run(ACCESS_RUN)
    expect(Object.keys(github.files()).sort()).toEqual(['README.md', 'access.json'])
  })
})

describe('parseBackupRepoEnv', () => {
  const GITHUB_CONTENT_REPO = 'owner-test/docs-hub-content'

  it('reads the setting', () => {
    const settings = { GITHUB_CONTENT_REPO, GITHUB_BACKUP_REPO: 'owner-test/docs-hub-backup' }
    expect(parseBackupRepoEnv(settings)).toEqual({ owner: 'owner-test', name: 'docs-hub-backup' })
  })

  it.each([undefined, '', 'docs-hub-backup', 'owner-test/..', 'owner/name/more'])('refuses %j', (value) => {
    expect(() => parseBackupRepoEnv({ GITHUB_CONTENT_REPO, GITHUB_BACKUP_REPO: value })).toThrow(
      new GitHubAppConfigError('Backup repo is not configured: GITHUB_BACKUP_REPO'),
    )
  })

  it.each(['owner-test/docs-hub-content', 'Owner-Test/Docs-Hub-Content', 'owner-test/docs-hub-content.git'])(
    'refuses the content repo as %s',
    (value) => {
      expect(() => parseBackupRepoEnv({ GITHUB_CONTENT_REPO, GITHUB_BACKUP_REPO: value })).toThrow(
        'GITHUB_BACKUP_REPO must not be the same repo as GITHUB_CONTENT_REPO',
      )
    },
  )

  it('refuses while the content repo is unknown, as the two cannot be told apart', () => {
    expect(() => parseBackupRepoEnv({ GITHUB_BACKUP_REPO: 'owner-test/docs-hub-backup' })).toThrow(GitHubAppConfigError)
  })
})
