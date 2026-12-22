// What sync.js relies on in the gate's /__hub/sync/* endpoints (apps/gate/src/sync-protocol.ts), over plain HTTP.
// They keep the test double (e2e/sync/server.ts) honest; e2e/gate-sync.spec.ts covers the real gate.
import { randomUUID } from 'node:crypto'
import { type APIRequestContext, expect, test } from '@playwright/test'
import {
  SYNC_KEEP_SNAPSHOTS,
  SYNC_MARKER_HEADER,
  SYNC_META_HEADER,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
  type SyncStateResponse,
  type SyncUploadMeta,
} from '../apps/gate/src/sync-protocol.ts'
import { SYNC_E2E_ORIGIN, TEST_COOKIE } from './sync/constants.ts'
import { inHub, sha256 } from './sync/helpers.ts'

const DEVICE = randomUUID()

/** The owner's session on a page of its own. */
function pageClient(request: APIRequestContext) {
  const testId = randomUUID()
  const session = { Cookie: `${TEST_COOKIE}=owner.${testId}` }
  const headers = { ...session, [SYNC_MARKER_HEADER]: '1' }
  const get = (path: string, extra: Record<string, string> = headers) =>
    request.get(`${SYNC_E2E_ORIGIN}${path}`, { headers: extra, failOnStatusCode: false })
  return {
    testId,
    session,
    get,
    async state(): Promise<SyncStateResponse> {
      return (await get(SYNC_STATE_PATH)).json()
    },
    /** Uploads `chunks` as one snapshot and returns the last answer; `stopAfter` leaves the upload unfinished. */
    async upload(
      chunks: string[],
      createdAt: number,
      baseVersion: number | null = null,
      { stopAfter = chunks.length, edited = false, reset = 0 } = {},
    ) {
      const bodies = chunks.map((chunk) => Buffer.from(chunk, 'utf8'))
      const whole = Buffer.concat(bodies)
      const upload = randomUUID()
      let answer: { status: number; body: Record<string, unknown> } = { status: 0, body: {} }
      for (const [idx, body] of bodies.slice(0, stopAfter).entries()) {
        const meta: SyncUploadMeta = {
          v: 1,
          upload,
          idx,
          count: bodies.length,
          size: whole.byteLength,
          checksum: sha256(whole),
          chunkSize: body.byteLength,
          chunkChecksum: sha256(body),
          deviceId: DEVICE,
          baseVersion,
          createdAt,
          edited,
          reset,
          reason: 'hidden',
        }
        const response = await request.post(`${SYNC_E2E_ORIGIN}${SYNC_SNAPSHOT_PATH}`, {
          headers: { ...headers, [SYNC_META_HEADER]: JSON.stringify(meta), 'Content-Type': 'text/plain;charset=UTF-8' },
          data: body,
        })
        answer = { status: response.status(), body: await response.json() }
      }
      return answer
    },
  }
}

const chunkPath = (id: unknown, idx: number | string) => `${SYNC_SNAPSHOT_PATH}?id=${id}&idx=${idx}`

test.describe('sync test double', () => {
  test.beforeEach(() => {
    test.skip(test.info().project.name !== 'pixel', 'plain HTTP: the viewport does not matter')
  })

  test('a snapshot is downloaded chunk by chunk, byte for byte', async ({ request }) => {
    const gate = pageClient(request)
    const chunks = ['{"v":1,"đ":"', '﻿chuỗi bắt đầu bằng U+FEFF', '"}']
    const { status, body } = await gate.upload(chunks, Date.now())
    expect([status, body.previous]).toEqual([201, null])
    const { latest, now, history } = await gate.state()
    expect(latest).toMatchObject({ id: body.id, chunks: 3, deviceId: DEVICE, baseVersion: null })
    expect(history).toEqual([latest])
    expect(Math.abs(now - Date.now())).toBeLessThan(60_000)
    for (const [idx, chunk] of chunks.entries()) {
      const response = await gate.get(chunkPath(body.id, idx))
      expect(response.status()).toBe(200)
      expect(response.headers()['content-type']?.toLowerCase()).toBe('text/plain;charset=utf-8')
      expect(response.headers()['cache-control']).toContain('no-store')
      expect(await response.body()).toEqual(Buffer.from(chunk, 'utf8'))
    }
  })

  test('refuses a chunk that does not exist, is not finished, is of another page or is not asked by sync.js', async ({
    request,
  }) => {
    const gate = pageClient(request)
    const { body } = await gate.upload(['một'], Date.now())
    await gate.upload(['dở', 'dang'], Date.now(), null, { stopAfter: 1 })
    expect((await gate.state()).history.map((s) => s.id)).toEqual([body.id])
    expect((await gate.get(chunkPath(body.id, 0))).status()).toBe(200)
    expect((await gate.get(chunkPath(body.id, 1))).status()).toBe(404)
    expect((await gate.get(chunkPath(Number(body.id) + 1_000_000, 0))).status()).toBe(404)
    for (const bad of [
      SYNC_SNAPSHOT_PATH,
      `${SYNC_SNAPSHOT_PATH}?id=${body.id}`,
      chunkPath(0, 0),
      chunkPath('1.5', 0),
      chunkPath(body.id, -1),
      chunkPath(body.id, 'x'),
    ]) {
      expect((await gate.get(bad)).status(), bad).toBe(400)
    }
    expect((await gate.get(chunkPath(body.id, 0), gate.session)).status()).toBe(403)
    expect((await pageClient(request).get(chunkPath(body.id, 0))).status()).toBe(404)
  })

  test('the latest is the one changed last, not the one uploaded last', async ({ request }) => {
    const gate = pageClient(request)
    const now = Date.now()
    const first = await gate.upload(['đầu'], now - 10_000)
    const second = await gate.upload(['mới'], now - 5_000, Number(first.body.id))
    expect(second.body.previous).toMatchObject({ id: first.body.id })
    const loser = await gate.upload(['cũ hơn'], now - 7_000, Number(first.body.id))
    expect(loser.status).toBe(201)
    expect(loser.body.previous).toMatchObject({ id: second.body.id, createdAt: now - 5_000 })
    const state = await gate.state()
    expect(state.latest?.id).toBe(second.body.id)
    expect(state.history.map((s) => s.id)).toEqual([second.body.id, loser.body.id, first.body.id])
    // Same time: the later upload. Only the checksum of the latest counts as a duplicate.
    const tie = await gate.upload(['cùng lúc'], now - 5_000)
    expect((await gate.state()).latest?.id).toBe(tie.body.id)
    expect(await gate.upload(['cùng lúc'], now)).toMatchObject({
      status: 200,
      body: { id: tie.body.id, duplicate: true },
    })
    expect((await gate.upload(['mới'], now)).status).toBe(201)
  })

  test('a clock that is ahead cannot block other devices, and an upload based on the latest replaces it', async ({
    request,
  }) => {
    const gate = pageClient(request)
    const tomorrow = Date.now() + 86_400_000
    const ahead = await gate.upload(['từ tương lai'], tomorrow)
    const { latest, now } = await gate.state()
    expect(latest?.createdAt).toBeLessThanOrEqual(now)
    for (let i = 1; i <= 3; i++) {
      const next = await gate.upload([`tiếp theo ${i}`], tomorrow + i, Number(ahead.body.id))
      expect((await gate.state()).latest?.id).toBe(next.body.id)
    }
  })

  test(`keeps the last ${SYNC_KEEP_SNAPSHOTS} uploads and never drops the latest`, async ({ request }) => {
    const gate = pageClient(request)
    const now = Date.now()
    const ids = [Number((await gate.upload(['mới nhất'], now)).body.id)]
    for (let i = 0; i < SYNC_KEEP_SNAPSHOTS + 1; i++) {
      const { body } = await gate.upload([`bản thua ${i}`], now - 100_000 - i)
      ids.push(Number(body.id))
      // A losing version is there right after its upload, however old its change is.
      expect((await gate.get(chunkPath(body.id, 0))).status()).toBe(200)
    }
    const { latest, history } = await gate.state()
    expect(latest?.id).toBe(ids[0])
    expect(history.map((s) => s.id).sort((x, y) => x - y)).toEqual([ids[0], ...ids.slice(-SYNC_KEEP_SNAPSHOTS)])
    expect((await gate.get(chunkPath(ids[1], 0))).status()).toBe(404)
  })

  test('what an app uploads by itself never pushes out a change by the owner', async ({ request }) => {
    const gate = pageClient(request)
    const now = Date.now()
    await gate.upload(['mới nhất'], now, null, { edited: true })
    const lost = await gate.upload(['sửa nhưng thua'], now - 1_000, null, { edited: true })
    for (let i = 1; i <= 40; i++) await gate.upload([`app tự ghi ${i}`], now + i)
    const { history } = await gate.state()
    expect(history).toHaveLength(SYNC_KEEP_SNAPSHOTS)
    expect(history.map((s) => s.id)).toContain(lost.body.id)
    expect((await gate.get(chunkPath(lost.body.id, 0))).status()).toBe(200)
  })

  test('the owner’s change that ends in the latest data marks that snapshot, with the time of the change', async ({
    request,
  }) => {
    const gate = pageClient(request)
    const now = Date.now()
    const first = await gate.upload(['app tự ghi'], 1)
    const again = await gate.upload(['app tự ghi'], now - 5_000, null, { edited: true })
    expect(again).toMatchObject({ status: 200, body: { id: first.body.id, duplicate: true } })
    expect((await gate.state()).latest).toMatchObject({ id: first.body.id, createdAt: now - 5_000 })
  })

  test('an older snapshot made the latest again, and what is made from it', async ({ request }) => {
    const gate = pageClient(request)
    const now = Date.now()
    const first = await gate.upload(['một'], now - 10_000)
    await gate.upload(['hai'], now - 5_000, Number(first.body.id))
    await inHub(request, gate.testId, 'promote', Number(first.body.id))
    const { latest } = await gate.state()
    expect(latest).toMatchObject({ id: first.body.id })
    expect(latest?.createdAt).toBeGreaterThanOrEqual(now)
    // Choosing it counts as a change made then (D-70): an older change made from it stays below, a later one wins.
    const before = await gate.upload(['một, sửa trước'], now - 7_000, Number(first.body.id))
    expect((await gate.state()).latest).toMatchObject({ id: first.body.id })
    const after = await gate.upload(['một, sửa sau'], Number(latest?.createdAt) + 500, Number(first.body.id))
    const { latest: now2, history } = await gate.state()
    // At most the gate's clock, which may still be behind that time.
    expect(now2?.id).toBe(after.body.id)
    expect(now2?.createdAt).toBeGreaterThan(Number(latest?.createdAt))
    expect(now2?.createdAt).toBeLessThanOrEqual(Number(latest?.createdAt) + 500)
    expect(history.find((s) => s.id === before.body.id)?.createdAt).toBe(now - 7_000)
  })

  test('after a reset of the page nothing is accepted that does not know about it', async ({ request }) => {
    const gate = pageClient(request)
    await gate.upload(['của khách cũ'], Date.now())
    expect((await gate.state()).reset).toBe(0)
    await inHub(request, gate.testId, 'reset')
    const { reset, history } = await gate.state()
    expect(reset).toBeGreaterThan(0)
    expect(history).toEqual([])
    expect(await gate.upload(['của khách cũ'], Date.now())).toMatchObject({
      status: 409,
      body: { error: 'page_reset' },
    })
    expect((await gate.upload(['của khách mới'], Date.now(), null, { reset })).status).toBe(201)
  })
})
