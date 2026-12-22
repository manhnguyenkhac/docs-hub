import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
  accessLog,
  createDb,
  kvCache,
  pages,
  pageVersions,
  rateLimits,
  syncChunks,
  syncSnapshots,
  usedGrants,
  webhookDeliveries,
} from '@docs-hub/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type BackupRepo, createGitHubBackupRepo, parseBackupRepoEnv } from '../backup/backup-repo.ts'
import { CONTENT_HEAD_KEY, MAX_PAGES_PER_RUN } from '../catalog/reconcile.ts'
import worker from '../index.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { addSnapshot, payloadOf } from '../test/snapshots.ts'
import { CRON_STEPS, type CronDeps, runCron } from './index.ts'
import { purgeExpired } from './purge.ts'

const db = createDb(env.DB)
const NOW = Date.parse('2026-12-10T08:00:00Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(NOW - ms)
let content: FakeContentRepo
let backupContent: FakeContentRepo
let backup: BackupRepo
let deps: CronDeps

beforeEach(async () => {
  await db.batch([
    db.delete(pages),
    db.delete(pageVersions),
    db.delete(webhookDeliveries),
    db.delete(kvCache),
    db.delete(usedGrants),
    db.delete(rateLimits),
    db.delete(accessLog),
    db.delete(syncSnapshots),
    db.delete(syncChunks),
  ])
  content = createFakeContentRepo()
  backupContent = createFakeContentRepo({ owner: 'owner-test', name: 'docs-hub-backup' })
  backup = createGitHubBackupRepo({ request: backupContent.request }, backupContent.repoName)
  deps = { contentRepo: () => content.repo, backupRepo: () => backup, now: () => NOW }
})

afterEach(() => {
  vi.restoreAllMocks()
})

const titles = async () =>
  (await db.select({ title: pages.title }).from(pages).orderBy(pages.slug)).map((row) => row.title)
const deliveryIds = async () =>
  (await db.select({ id: webhookDeliveries.deliveryId }).from(webhookDeliveries)).map((row) => row.id).sort()
/** Runs of the two triggers of wrangler.jsonc. */
const catalogCron = () => runCron({ cron: '*/15 * * * *', scheduledTime: NOW }, env, deps)
const backupCron = (scheduledTime = NOW) => runCron({ cron: '*/5 * * * *', scheduledTime }, env, deps)
const addOldDelivery = () =>
  db.insert(webhookDeliveries).values({ deliveryId: 'old', event: 'push', receivedAt: ago(31 * DAY), status: 'done' })

describe('the trigger of the catalog', () => {
  it('brings the catalog in line after a lost webhook', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await content.push('Hai trang', {
      'cai-dat': { meta: pageMeta('Cài đặt') },
      'so-tay': { meta: pageMeta('Sổ tay') },
    })
    await catalogCron()
    expect(await titles()).toEqual(['Cài đặt', 'Sổ tay'])

    // This push (one page edited, one removed, one added) never reaches the hub.
    const head = await content.push('Push bị mất webhook', {
      'cai-dat': { meta: pageMeta('Cài đặt bản mới') },
      'so-tay': null,
      'trang-moi': { meta: pageMeta('Trang mới') },
    })
    await catalogCron()

    expect(await titles()).toEqual(['Cài đặt bản mới', 'Trang mới'])
    expect((await db.select().from(kvCache)).find((row) => row.key === CONTENT_HEAD_KEY)?.value).toBe(head)
  })

  it('finishes the pages over the per-run limit in later runs', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const count = MAX_PAGES_PER_RUN + 2
    const many = Array.from({ length: count }, (_, i) => [`trang-${i}`, { meta: pageMeta(`Trang ${i}`) }])
    await content.push('Nhiều trang', Object.fromEntries(many))

    await catalogCron()
    expect(await titles()).toHaveLength(MAX_PAGES_PER_RUN)
    await catalogCron()
    expect(await titles()).toHaveLength(count)
  })

  it('still purges when GitHub fails, logs the status and reports the run as failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await addOldDelivery()
    content.failNext(500)

    await expect(catalogCron()).rejects.toThrow('Cron steps failed: reconcile')

    expect(await deliveryIds()).toEqual([])
    expect(error).toHaveBeenCalledOnce()
    expect(error.mock.calls[0]?.[0]).toMatch(/^Cron reconcile failed: .*500/)
  })

  it('logs only the name of an unexpected error, whose message can carry query parameters', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    deps.contentRepo = () => {
      throw new RangeError('params: secret-value')
    }

    await expect(catalogCron()).rejects.toThrow(/^Cron steps failed: reconcile$/)

    expect(error.mock.calls).toEqual([['Cron reconcile failed: RangeError']])
  })

  it('leaves the backup to its own trigger', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await content.push('Một trang', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await addSnapshot(db, 'so-tay', payloadOf(100), ago(HOUR))
    await catalogCron()
    expect(await titles()).toEqual(['Sổ tay'])
    expect(backupContent.requests).toEqual([])
  })

  it('has steps for exactly the triggers of wrangler.jsonc', () => {
    // TEST_CRONS exists only in tests (vitest.config.ts).
    const { TEST_CRONS } = env as Cloudflare.Env & { TEST_CRONS: string[] }
    expect(Object.keys(CRON_STEPS).sort()).toEqual([...TEST_CRONS].sort())
  })

  it.each(['', '0 * * * *'])(
    'does nothing and reports the run as failed for the unknown trigger "%s"',
    async (cron) => {
      await addOldDelivery()
      await addSnapshot(db, 'so-tay', payloadOf(100), ago(HOUR))
      await expect(runCron({ cron, scheduledTime: NOW }, env, deps)).rejects.toThrow(`No cron steps for "${cron}"`)
      expect(await deliveryIds()).toEqual(['old'])
      expect([...content.requests, ...backupContent.requests]).toEqual([])
    },
  )
})

describe('the trigger of the backup', () => {
  it('copies app data and does none of the other steps', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await addOldDelivery()
    await addSnapshot(db, 'so-tay', payloadOf(100), ago(HOUR))

    await backupCron()

    expect(backupContent.files()['snapshots/so-tay/latest/payload-001.txt']).toBe(payloadOf(100))
    expect(log.mock.calls).toEqual([[expect.stringMatching(/^Cron backup: so-tay snapshot \d+ at [0-9a-f]{7}$/)]])
    expect(await deliveryIds()).toEqual(['old'])
    expect(content.requests).toEqual([])
  })

  it('writes access.json in the run planned for 20:00 UTC', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backupCron(Date.parse('2026-12-10T20:00:00Z'))
    expect(Object.keys(backupContent.files())).toContain('access.json')
    expect(log.mock.calls).toEqual([[expect.stringMatching(/^Cron backup: access\.json at [0-9a-f]{7}$/)]])
  })

  it('reports the run as failed when GitHub refuses, with the endpoint and status only', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await addSnapshot(db, 'so-tay', payloadOf(100), ago(HOUR))
    backupContent.failNext(403, { on: '/git/blobs' })
    await expect(backupCron()).rejects.toThrow(/^Cron steps failed: backup$/)
    expect(error.mock.calls).toEqual([['Cron backup failed: GitHub POST /repos/{owner}/{repo}/git/blobs returned 403']])
  })

  it('reports the run as failed when the backup repo is not private', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const open = createFakeContentRepo({ owner: 'owner-test', name: 'docs-hub-backup' }, { public: true })
    deps.backupRepo = () => createGitHubBackupRepo({ request: open.request }, open.repoName)
    await addSnapshot(db, 'so-tay', payloadOf(100), ago(HOUR))
    await expect(backupCron()).rejects.toThrow(/^Cron steps failed: backup$/)
    expect(error.mock.calls).toEqual([['Cron backup failed: GITHUB_BACKUP_REPO is not a private repo']])
  })

  it('skips the backup with a warning when it would write to the content repo', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const name = 'owner-test/docs-hub-content'
    deps.backupRepo = () => {
      const repo = parseBackupRepoEnv({ GITHUB_CONTENT_REPO: name, GITHUB_BACKUP_REPO: name })
      return createGitHubBackupRepo({ request: content.request }, repo)
    }
    await addSnapshot(db, 'so-tay', payloadOf(100), ago(HOUR))

    await backupCron()

    expect(warn.mock.calls).toEqual([
      ['Cron backup skipped: GITHUB_BACKUP_REPO must not be the same repo as GITHUB_CONTENT_REPO'],
    ])
    expect(content.requests).toEqual([])
  })
})

describe('the scheduled handler', () => {
  // The test settings leave the GitHub App unconfigured, as on a hub before its first setup.
  it('skips the reconcile while GitHub is not configured and still purges', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await db
      .insert(webhookDeliveries)
      .values({ deliveryId: 'old', event: 'push', receivedAt: new Date('2020-01-01'), status: 'done' })

    await worker.scheduled(createScheduledController({ cron: '*/15 * * * *' }), env)

    expect(await deliveryIds()).toEqual([])
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^Cron reconcile skipped: GitHub App is not configured/)]])
  })

  it('skips the backup while GitHub is not configured', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await worker.scheduled(createScheduledController({ cron: '*/5 * * * *' }), env)
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^Cron backup skipped: GitHub App is not configured/)]])
  })
})

describe('purgeExpired', () => {
  it('deletes what is past its time and keeps the rest', async () => {
    await db.batch([
      db.insert(webhookDeliveries).values([
        { deliveryId: 'old', event: 'push', receivedAt: ago(30 * DAY + 1), status: 'failed' },
        { deliveryId: 'fresh', event: 'push', receivedAt: ago(30 * DAY), status: 'done' },
      ]),
      db.insert(kvCache).values([
        { key: 'expired', value: 'x', expiresAt: ago(1) },
        { key: 'valid', value: 'x', expiresAt: ago(-HOUR) },
        { key: 'never-expires', value: 'x', expiresAt: null },
      ]),
      db.insert(usedGrants).values([
        { jti: 'old', expiresAt: ago(HOUR + 1) },
        { jti: 'just-expired', expiresAt: ago(1) },
      ]),
      db.insert(rateLimits).values([
        { key: 'old', windowStart: ago(DAY + 1), count: 5 },
        { key: 'open', windowStart: ago(HOUR), count: 5 },
      ]),
      db.insert(accessLog).values([
        { slug: 'cai-dat', at: ago(180 * DAY + 1), kind: 'owner', path: '/old' },
        { slug: 'cai-dat', at: ago(180 * DAY), kind: 'owner', path: '/fresh' },
      ]),
    ])

    await purgeExpired(db, NOW)

    expect(await deliveryIds()).toEqual(['fresh'])
    expect((await db.select().from(kvCache)).map((row) => row.key).sort()).toEqual(['never-expires', 'valid'])
    expect((await db.select().from(usedGrants)).map((row) => row.jti)).toEqual(['just-expired'])
    expect((await db.select().from(rateLimits)).map((row) => row.key)).toEqual(['open'])
    expect((await db.select().from(accessLog)).map((row) => row.path)).toEqual(['/fresh'])
  })

  it('deletes at most `limit` rows per table and run', async () => {
    await db
      .insert(rateLimits)
      .values(Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, windowStart: ago(2 * DAY), count: 1 })))

    await purgeExpired(db, NOW, 2)
    expect(await db.select().from(rateLimits)).toHaveLength(3)
    await purgeExpired(db, NOW, 2)
    await purgeExpired(db, NOW, 2)
    expect(await db.select().from(rateLimits)).toHaveLength(0)
  })
})
