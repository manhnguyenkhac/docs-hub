import { env } from 'cloudflare:workers'
import { accessLog, createDb, syncChunks, syncSnapshots } from '@docs-hub/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { purgeExpired } from './purge.ts'

// Rows the gate leaves behind. The other tables are covered in index.test.ts.

const db = createDb(env.DB)
const NOW = Date.UTC(2026, 11, 13, 5)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(NOW - ms)

beforeEach(async () => {
  await db.batch([db.delete(accessLog), db.delete(syncSnapshots), db.delete(syncChunks)])
})

/** A snapshot of two chunks, of which an unfinished upload has only the first. */
async function seedUpload(name: string, receivedAt: Date, isComplete: boolean): Promise<void> {
  const [row] = await db
    .insert(syncSnapshots)
    .values({
      uploadId: name,
      slug: 'so-chi-tieu',
      deviceId: 'device',
      size: 4,
      checksum: name,
      chunkCount: 2,
      createdAt: receivedAt,
      receivedAt,
      completedAt: isComplete ? receivedAt : null,
    })
    .returning({ id: syncSnapshots.id })
  const snapshotId = row?.id as number
  await db.insert(syncChunks).values([{ snapshotId, idx: 0, data: name }])
  if (isComplete) await db.insert(syncChunks).values([{ snapshotId, idx: 1, data: name }])
}

describe('purgeExpired on the rows of the gate', () => {
  it('drops uploads that never finished, with their chunks, and no snapshot', async () => {
    await seedUpload('given-up', ago(HOUR + 1), false)
    await seedUpload('still-running', ago(HOUR - 1), false)
    await seedUpload('old-snapshot', ago(400 * DAY), true)

    await purgeExpired(db, NOW)

    expect((await db.select().from(syncSnapshots)).map((row) => row.uploadId)).toEqual([
      'still-running',
      'old-snapshot',
    ])
    expect((await db.select().from(syncChunks)).map((row) => row.data)).toEqual([
      'still-running',
      'old-snapshot',
      'old-snapshot',
    ])
  })

  it('leaves no chunk without its upload when there are more than the limit', async () => {
    for (const name of ['a', 'b', 'c']) await seedUpload(name, ago(DAY), false)

    await purgeExpired(db, NOW, 2)

    expect((await db.select().from(syncSnapshots)).map((row) => row.uploadId)).toEqual(['c'])
    expect((await db.select().from(syncChunks)).map((row) => row.data)).toEqual(['c'])
  })

  it('forgets refusals after 14 days but keeps who was let in', async () => {
    await db.insert(accessLog).values([
      { slug: 'cai-dat', at: ago(14 * DAY + 1), kind: 'denied', path: '/old-refusal' },
      { slug: 'cai-dat', at: ago(14 * DAY), kind: 'denied', path: '/new-refusal' },
      { slug: 'cai-dat', at: ago(100 * DAY), kind: 'link', path: '/old-visit' },
    ])

    await purgeExpired(db, NOW)

    expect((await db.select().from(accessLog)).map((row) => row.path)).toEqual(['/new-refusal', '/old-visit'])
  })

  it('does not read every old visit to find the refusals', async () => {
    // Refusals older than 16 days are left to the rule of 180 days: the search stays within two days of rows.
    await db.insert(accessLog).values([
      { slug: 'cai-dat', at: ago(16 * DAY), kind: 'denied', path: '/last-in-reach' },
      { slug: 'cai-dat', at: ago(16 * DAY + 1), kind: 'denied', path: '/out-of-reach' },
      { slug: 'cai-dat', at: ago(180 * DAY + 1), kind: 'denied', path: '/too-old-for-all' },
    ])

    await purgeExpired(db, NOW)

    expect((await db.select().from(accessLog)).map((row) => row.path)).toEqual(['/out-of-reach'])
  })
})
