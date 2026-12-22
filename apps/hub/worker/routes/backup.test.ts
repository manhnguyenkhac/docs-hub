import { env } from 'cloudflare:workers'
import {
  apiTokens,
  createDb,
  eq,
  kvCache,
  pageAccess,
  pages,
  shareLinks,
  sql,
  syncChunks,
  syncSnapshots,
  user,
} from '@docs-hub/db'
import { type BackupResponse, sha256Hex } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SYNC_CHUNK_MAX_BYTES } from '../../../gate/src/sync-protocol.ts'
import { BACKUP_PAGE_PREFIX } from '../backup/snapshots.ts'
import type { CookieJar } from '../test/auth-flow.ts'
import { callHub, errorCode, issueToken, seedPage, signInOwner } from '../test/hub-client.ts'
import { addSnapshot, payloadOf, rowsOf } from '../test/snapshots.ts'

// Who may call these routes is covered for every token route by auth/api-token.test.ts.

const db = createDb(env.DB)
const at = (hour: number) => new Date(Date.UTC(2026, 11, 13, hour))
let jar: CookieJar

beforeEach(async () => {
  const tables = [user, apiTokens, pages, pageAccess, shareLinks, syncSnapshots, syncChunks, kvCache]
  for (const table of tables) await db.delete(table)
  jar = await signInOwner()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const list = async () => (await (await callHub('/api/backup', { jar })).json()) as BackupResponse
const setLastBackup = (slug: string, time: Date) =>
  db.insert(kvCache).values({ key: BACKUP_PAGE_PREFIX + slug, value: JSON.stringify({ doneAt: time.getTime() }) })
const chunk = (id: number | string, idx: number | string) =>
  callHub(`/api/backup/snapshots/${id}/chunks/${idx}`, { jar })

describe('GET /api/backup', () => {
  it('is empty before the first snapshot', async () => {
    expect(await list()).toEqual({ pages: [], access: { pages: [] } })
  })

  it('lists the latest snapshot of each page and its last backup', async () => {
    await seedPage(db, 'so-tay', { title: 'Sổ tay' })
    // The gate has pruned the snapshot this was the backup of.
    await setLastBackup('so-tay', at(2))
    const latest = payloadOf(1_200_000, 'mới')
    const id = await addSnapshot(db, 'so-tay', latest, at(4), { createdAt: at(3) })
    // Lost a conflict and arrived last; and one that has not arrived yet.
    await addSnapshot(db, 'so-tay', payloadOf(100, 'bản thua'), at(5), { createdAt: at(1) })
    await addSnapshot(db, 'so-tay', payloadOf(100, 'dở dang'), at(6), { completedAt: null })
    // Its page is not in the catalog.
    await addSnapshot(db, 'ghi-chu', payloadOf(100), at(5), { backedUpAt: at(6) })
    await setLastBackup('ghi-chu', at(6))

    const { pages: listed } = await list()

    expect(listed.map(({ slug, title, lastBackupAt }) => ({ slug, title, lastBackupAt }))).toEqual([
      { slug: 'ghi-chu', title: 'ghi-chu', lastBackupAt: at(6).toISOString() },
      { slug: 'so-tay', title: 'Sổ tay', lastBackupAt: at(2).toISOString() },
    ])
    expect(listed[1]?.snapshot).toEqual({
      id,
      createdAt: at(3).toISOString(),
      size: new TextEncoder().encode(latest).byteLength,
      checksum: await sha256Hex(latest),
      deviceId: '0c0f0e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00',
      chunks: rowsOf(latest).length,
      backedUpAt: null,
    })
    expect(listed[0]?.snapshot.backedUpAt).toBe(at(6).toISOString())
  })

  it('gives no date for data nobody has edited, and lists every page when a device sent an impossible time', async () => {
    const times = {
      'chua-sua': 1,
      'dong-ho-sai-1': -9e15,
      'dong-ho-sai-2': 9e15,
      'truoc-moc': 1e12 - 1,
      'tu-moc': 1e12,
    }
    for (const [slug, time] of Object.entries(times)) {
      const createdAt = sql`CAST(${time} AS INTEGER)` as unknown as Date
      await addSnapshot(db, slug, payloadOf(100), at(1), { createdAt })
    }
    expect((await list()).pages.map(({ slug, snapshot }) => [slug, snapshot.createdAt])).toEqual([
      ['chua-sua', null],
      ['dong-ho-sai-1', null],
      ['dong-ho-sai-2', '+275760-09-13T00:00:00.000Z'],
      ['truoc-moc', null],
      ['tu-moc', '2001-09-09T01:46:40.000Z'],
    ])
  })

  it('describes the access settings without their secrets, to a token of scope backup:read too', async () => {
    await seedPage(db, 'cai-dat')
    const secrets = { passwordHash: 'secret-hash', passwordSalt: 'secret-salt' }
    await db.insert(pageAccess).values({ slug: 'cai-dat', visibility: 'password', credVersion: 4321, ...secrets })
    await db
      .insert(shareLinks)
      .values({ slug: 'cai-dat', tokenHash: 'secret-token', label: 'Chị Bình', expiresAt: at(9) })

    const response = await callHub('/api/backup', { token: await issueToken(db, ['backup:read']) })
    const body = await response.text()

    expect(JSON.parse(body).access).toEqual({
      pages: [
        {
          slug: 'cai-dat',
          visibility: 'password',
          hasPassword: true,
          links: [{ label: 'Chị Bình', expiresAt: at(9).toISOString() }],
        },
      ],
    })
    expect(body).not.toMatch(/secret|4321/)
  })
})

describe('GET /api/backup/snapshots/:id/chunks/:idx', () => {
  it('hands out pieces that join to the payload, characters whole', async () => {
    const payload = `${'x'.repeat(SYNC_CHUNK_MAX_BYTES)}\uFEFF${payloadOf(1_200_000)}`
    const id = await addSnapshot(db, 'so-tay', payload, at(1))
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const texts: string[] = []
    const { pages: listed } = await list()
    for (let idx = 0; idx < (listed[0]?.snapshot.chunks ?? 0); idx++) {
      const response = await chunk(id, idx)
      expect(response.status).toBe(200)
      texts.push(decoder.decode(await response.arrayBuffer()))
    }
    expect(texts.length).toBeGreaterThan(2)
    expect(texts.every((text, idx) => text === rowsOf(payload)[idx])).toBe(true)
    expect(texts.join('') === payload).toBe(true)
  })

  it('can only be saved, never shown, by a browser', async () => {
    const id = await addSnapshot(db, 'so-tay', '<script>alert(1)</script>', at(1))
    const response = await chunk(id, 0)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'no-store',
    })
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('<script>alert(1)</script>')
  })

  it('answers 404 for anything that is not a chunk of a completed snapshot', async () => {
    const id = await addSnapshot(db, 'so-tay', payloadOf(100), at(1))
    const unfinished = await addSnapshot(db, 'so-tay', payloadOf(100), at(2), { completedAt: null })
    const missing: [number | string, number | string][] = [
      [id, 1],
      [id, '-1'],
      [id, '0.5'],
      [id, '1e0'],
      [id, '9'.repeat(30)],
      [id + 100, 0],
      ['abc', 0],
      [unfinished, 0],
    ]
    for (const [snapshot, idx] of missing) {
      const response = await chunk(snapshot, idx)
      expect(response.status, `${snapshot}/${idx}`).toBe(404)
      expect(await errorCode(response)).toBe('snapshot_not_found')
    }
    await db.delete(syncSnapshots).where(eq(syncSnapshots.id, id))
    expect((await chunk(id, 0)).status).toBe(404)
  })
})
