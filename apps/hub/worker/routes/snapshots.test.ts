import { env } from 'cloudflare:workers'
import {
  API_TOKEN_SCOPES,
  apiTokens,
  createDb,
  eq,
  kvCache,
  pages,
  sql,
  syncChunks,
  syncSnapshots,
  user,
} from '@docs-hub/db'
import { PageSnapshotsSchema, SYNC_EXCLUDE_PREFIX, sha256Hex } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isWaiting, markBackedUp, nextBackupJob } from '../backup/snapshots.ts'
import type { CookieJar } from '../test/auth-flow.ts'
import { callHub, errorCode, hubRequest, issueToken, seedPage, signInOwner, worker } from '../test/hub-client.ts'
import { addSnapshot, payloadOf, rowsOf } from '../test/snapshots.ts'

const db = createDb(env.DB)
/** Well before the moment the tests run. */
const at = (hour: number) => new Date(Date.UTC(2026, 9, 1, hour))
const PHONE = '7f3b21aa-1b2c-4d3e-8f4a-5b6c7d8e9f00'
let jar: CookieJar

beforeEach(async () => {
  const tables = [user, apiTokens, pages, syncSnapshots, syncChunks, kvCache]
  for (const table of tables) await db.delete(table)
  jar = await signInOwner()
  await seedPage(db, 'so-tay', { sync: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const LIST = '/api/pages/so-tay/snapshots'
const list = async (path = LIST) => {
  const response = await callHub(path, { jar })
  expect(response.status).toBe(200)
  // The SPA refuses an answer that does not match the contract.
  return PageSnapshotsSchema.parse(await response.json())
}
const use = (id: number | string, slug = 'so-tay') =>
  callHub(`/api/pages/${slug}/snapshots/${id}/use`, { method: 'POST', jar, body: {} })
const rowOf = async (id: number) => (await db.select().from(syncSnapshots).where(eq(syncSnapshots.id, id)))[0]
const allRows = () => db.select().from(syncSnapshots).orderBy(syncSnapshots.id)

describe('GET /api/pages/:slug/snapshots', () => {
  it('says when the gate refuses the page because its page.json has lost the list of what is never uploaded', async () => {
    const note = async (value: string) => {
      const row = { key: `${SYNC_EXCLUDE_PREFIX}so-tay`, value }
      await db.insert(kvCache).values(row).onConflictDoUpdate({ target: kvCache.key, set: { value } })
    }
    const exclusions = ['localStorage:pin']
    expect(await list()).toEqual({ sync: true, snapshots: [] })
    for (const value of ['{"names":[],"fingerprint":""}', '{', '[]', 'null']) {
      await note(value)
      expect(await list(), value).toEqual({ sync: true, snapshots: [] })
    }
    await note('{"names":["localStorage:pin"],"fingerprint":"0"}')
    expect(await list()).toEqual({ sync: true, exclusions, snapshots: [] })
    await note('{"names":["localStorage:pin"],"fingerprint":"0","missing":["localStorage:pin"]}')
    expect(await list()).toEqual({ sync: true, exclusions, missingExclusions: exclusions, snapshots: [] })
    // The list of a page that does not sync now is the one it starts with later.
    await db.update(pages).set({ sync: false })
    expect(await list()).toEqual({ sync: false, exclusions, snapshots: [] })
  })

  it('lists the complete copies of the page, the one in use first, without their data', async () => {
    const large = payloadOf(600_000, 'đang dùng')
    const inUse = await addSnapshot(db, 'so-tay', large, at(4), { createdAt: at(3), deviceId: PHONE })
    // Lost a conflict and arrived last.
    const lost = await addSnapshot(db, 'so-tay', payloadOf(100, 'bản thua'), at(5), {
      createdAt: at(1),
      backedUpAt: at(5),
    })
    // Two with the same time: the later upload comes first.
    const older = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(1), { createdAt: at(0) })
    const newer = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ hơn'), at(1), { createdAt: at(0) })
    await addSnapshot(db, 'so-tay', payloadOf(100, 'dở dang'), at(6), { completedAt: null })
    await addSnapshot(db, 'ghi-chu', payloadOf(100, 'trang khác'), at(7))

    const response = await callHub(LIST, { jar })
    const body = await response.text()
    const { sync, snapshots } = PageSnapshotsSchema.parse(JSON.parse(body))

    expect(sync).toBe(true)
    expect(snapshots.map((snapshot) => snapshot.id)).toEqual([inUse, lost, newer, older])
    expect(snapshots.map((snapshot) => snapshot.current)).toEqual([true, false, false, false])
    expect(JSON.parse(body).snapshots[0]).toEqual({
      id: inUse,
      createdAt: at(3).toISOString(),
      receivedAt: at(4).toISOString(),
      size: new TextEncoder().encode(large).byteLength,
      checksum: await sha256Hex(large),
      chunks: rowsOf(large).length,
      device: '7f3b21aa',
      current: true,
      backedUp: false,
    })
    expect(snapshots[1]?.backedUp).toBe(true)
    expect(body).not.toContain('ổ đĩa')
    expect(body).not.toContain(PHONE)
  })

  it('tells a page without data sync from one that has sent nothing yet', async () => {
    await seedPage(db, 'ghi-chu')
    expect(await list()).toEqual({ sync: true, snapshots: [] })
    expect(await list('/api/pages/ghi-chu/snapshots')).toEqual({ sync: false, snapshots: [] })
  })

  it('still lists every copy when a device sent an impossible time', async () => {
    await addSnapshot(db, 'so-tay', payloadOf(100), at(1), { createdAt: sql`-9e15` as unknown as Date })
    await addSnapshot(db, 'so-tay', payloadOf(100), at(1))
    expect((await list()).snapshots.map((snapshot) => snapshot.createdAt.slice(0, 4))).toEqual(['2026', '1970'])
  })

  it('answers 404 for a page that is not in the catalog, even one with copies', async () => {
    await addSnapshot(db, 'da-xoa', payloadOf(100), at(1))
    const response = await callHub('/api/pages/da-xoa/snapshots', { jar })
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('page_not_found')
  })
})

describe('POST /api/pages/:slug/snapshots/:id/use', () => {
  it('puts an older copy first, changes no other and keeps the data where it is', async () => {
    const lost = await addSnapshot(db, 'so-tay', payloadOf(100, 'bản thua'), at(1), { backedUpAt: at(2) })
    const inUse = await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(3), { backedUpAt: at(4) })
    const before = await rowOf(inUse)
    const start = Date.now()

    const response = await use(lost)

    expect(response.status).toBe(200)
    const { snapshots } = PageSnapshotsSchema.parse(await response.json())
    expect(snapshots.map(({ id, current, backedUp }) => ({ id, current, backedUp }))).toEqual([
      { id: lost, current: true, backedUp: false },
      { id: inUse, current: false, backedUp: true },
    ])
    const row = await rowOf(lost)
    expect(row?.createdAt.getTime()).toBeGreaterThanOrEqual(start)
    expect(row?.createdAt.getTime()).toBeLessThanOrEqual(Date.now())
    expect(row?.completedAt).toEqual(at(1))
    expect(await rowOf(inUse)).toEqual(before)
    expect(await db.select().from(syncChunks).orderBy(syncChunks.snapshotId)).toEqual([
      { snapshotId: lost, idx: 0, data: payloadOf(100, 'bản thua') },
      { snapshotId: inUse, idx: 0, data: payloadOf(100, 'đang dùng') },
    ])
    expect(await list()).toEqual({ sync: true, snapshots })
  })

  it('goes above a copy in use whose time is ahead of the hub', async () => {
    const older = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(1))
    const ahead = new Date(Date.now() + 60 * 60 * 1000)
    const inUse = await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(2), { createdAt: ahead })
    expect((await use(older)).status).toBe(200)
    expect((await rowOf(older))?.createdAt.getTime()).toBe(ahead.getTime() + 1)
    expect((await list()).snapshots.map((snapshot) => snapshot.id)).toEqual([older, inUse])
  })

  it('is backed up again, as the copy the page uses', async () => {
    const older = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(1), { backedUpAt: at(1) })
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(2), { backedUpAt: at(2) })
    expect(await nextBackupJob(db, Date.now())).toBeNull()
    await use(older)
    expect((await nextBackupJob(db, Date.now()))?.snapshot.id).toBe(older)
    await markBackedUp(db, older, Date.now())
    expect(await isWaiting(db, older)).toBe(false)
  })

  it('changes nothing when the copy is in use already, and says it worked', async () => {
    const older = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(1))
    const inUse = await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(2), { backedUpAt: at(3) })
    const before = await allRows()
    const response = await use(inUse)
    expect(response.status).toBe(200)
    expect(PageSnapshotsSchema.parse(await response.json()).snapshots.map(({ id }) => id)).toEqual([inUse, older])
    expect(await allRows()).toEqual(before)
  })

  it('refuses anything that is not a complete copy of this page', async () => {
    await seedPage(db, 'ghi-chu', { sync: true })
    const pruned = await addSnapshot(db, 'so-tay', payloadOf(100, 'đã dọn'), at(0))
    await db.delete(syncSnapshots).where(eq(syncSnapshots.id, pruned))
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(2))
    const unfinished = await addSnapshot(db, 'so-tay', payloadOf(100, 'dở dang'), at(1), { completedAt: null })
    const foreign = await addSnapshot(db, 'ghi-chu', payloadOf(100, 'trang khác'), at(1))
    await addSnapshot(db, 'ghi-chu', payloadOf(100, 'trang khác, đang dùng'), at(2))
    const before = await allRows()
    for (const id of [pruned, unfinished, foreign, foreign + 100, 0, -1, '1.5', '1e1', 'abc', '9'.repeat(30)]) {
      const response = await use(id)
      expect(response.status, String(id)).toBe(404)
      expect(await errorCode(response)).toBe('snapshot_not_found')
    }
    expect(await allRows()).toEqual(before)
  })

  it('leaves the copies of a page that is no longer in the catalog alone', async () => {
    const older = await addSnapshot(db, 'da-xoa', payloadOf(100, 'cũ'), at(1))
    await addSnapshot(db, 'da-xoa', payloadOf(100, 'đang dùng'), at(2))
    const before = await allRows()
    const response = await use(older, 'da-xoa')
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('page_not_found')
    expect(await allRows()).toEqual(before)
  })
})

describe('who may call them', () => {
  it('only the signed-in owner, from the hub itself', async () => {
    const older = await addSnapshot(db, 'so-tay', payloadOf(100, 'cũ'), at(1))
    await addSnapshot(db, 'so-tay', payloadOf(100, 'đang dùng'), at(2))
    const before = await allRows()
    const path = `${LIST}/${older}/use`
    const token = await issueToken(db, [...API_TOKEN_SCOPES])
    const withoutOrigin = hubRequest(path, { method: 'POST', jar, body: {} })
    withoutOrigin.headers.delete('Origin')

    const refused: [name: string, response: Promise<Response>, status: number, code: string][] = [
      ['list, no session', callHub(LIST), 401, 'unauthorized'],
      ['use, no session', callHub(path, { method: 'POST', body: {} }), 401, 'unauthorized'],
      ['list, token', callHub(LIST, { token }), 403, 'token_not_allowed'],
      ['use, token', callHub(path, { method: 'POST', token, body: {} }), 403, 'token_not_allowed'],
      ['use, token next to a session', callHub(path, { method: 'POST', token, jar }), 403, 'token_not_allowed'],
      ['use, no Origin', worker(withoutOrigin), 403, 'forbidden_origin'],
      [
        'use, from a page',
        callHub(path, { method: 'POST', jar, headers: { Origin: 'https://so-tay.pages.test' } }),
        403,
        'forbidden_origin',
      ],
    ]
    for (const [name, answer, status, code] of refused) {
      const response = await answer
      expect(response.status, name).toBe(status)
      expect(await errorCode(response), name).toBe(code)
    }
    expect(await allRows()).toEqual(before)
  })
})
