import { env } from 'cloudflare:workers'
import { createDb, pageAccess, pages, session, user } from '@docs-hub/db'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { callHub, issueToken, seedPage, signInOwner } from '../test/hub-client.ts'

const db = createDb(env.DB)
const signOut = (options: Parameters<typeof callHub>[1]) =>
  callHub('/api/devices/sign-out', { method: 'POST', ...options })

beforeEach(async () => {
  await db.batch([db.delete(user), db.delete(session), db.delete(pages), db.delete(pageAccess)])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('ends the other hub sessions and every page cookie, and keeps the access levels', async () => {
  const lost = await signInOwner()
  const here = await signInOwner()
  await seedPage(db, 'cai-dat')
  await seedPage(db, 'so-tay')
  await db.insert(pageAccess).values([
    { slug: 'so-tay', visibility: 'password', passwordHash: 'h', passwordSalt: 's', credVersion: 4 },
    // A removed page: its deploy still answers, so its cookies end too.
    { slug: 'da-xoa', visibility: 'private', credVersion: 2 },
  ])
  const before = Math.floor(Date.now() / 1000)

  expect((await signOut({ jar: here })).status).toBe(200)

  expect((await callHub('/api/me', { jar: lost })).status).toBe(401)
  expect((await callHub('/api/me', { jar: here })).status).toBe(200)
  const rules = new Map((await db.select().from(pageAccess)).map((rule) => [rule.slug, rule]))
  expect([...rules.keys()].sort()).toEqual(['cai-dat', 'da-xoa', 'so-tay'])
  for (const rule of rules.values()) expect(rule.credVersion).toBeGreaterThanOrEqual(before)
  expect(rules.get('cai-dat')).toMatchObject({ visibility: 'private' })
  expect(rules.get('so-tay')).toMatchObject({ visibility: 'password', passwordHash: 'h' })
})

it('counts up again when it runs twice within a second', async () => {
  const jar = await signInOwner()
  await seedPage(db, 'cai-dat')
  await signOut({ jar })
  const [first] = await db.select().from(pageAccess)
  await signOut({ jar })
  const [second] = await db.select().from(pageAccess)
  expect(second?.credVersion).toBeGreaterThan(first?.credVersion ?? 0)
})

it('needs the owner: no session or an API token changes nothing', async () => {
  await seedPage(db, 'cai-dat')
  expect((await signOut({})).status).toBe(401)
  expect((await signOut({ token: await issueToken(db, ['pages:write']) })).status).toBe(403)
  expect(await db.select().from(pageAccess)).toEqual([])
})
