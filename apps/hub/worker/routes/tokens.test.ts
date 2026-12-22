import { env } from 'cloudflare:workers'
import { API_TOKEN_SCOPES, apiTokens, createDb, user } from '@docs-hub/db'
import {
  API_TOKEN_PATTERN,
  type ApiTokenCreated,
  type ApiTokensResponse,
  sha256Hex,
  TOKEN_SCOPES,
} from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CookieJar } from '../test/auth-flow.ts'
import { callHub, errorCode, issueToken, signInOwner } from '../test/hub-client.ts'

const db = createDb(env.DB)
let jar: CookieJar

beforeEach(async () => {
  await db.batch([db.delete(user), db.delete(apiTokens)])
  jar = await signInOwner()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const create = (body: unknown) => callHub('/api/tokens', { method: 'POST', jar, body })
const list = async () => ((await (await callHub('/api/tokens', { jar })).json()) as ApiTokensResponse).tokens

it('offers exactly the scopes of the database package', () => {
  expect([...TOKEN_SCOPES].sort()).toEqual([...API_TOKEN_SCOPES].sort())
})

describe('POST /api/tokens', () => {
  it('returns the token once and stores only its SHA-256', async () => {
    const response = await create({ name: ' Máy ở nhà ', scopes: ['pages:write', 'pages:write'] })
    expect(response.status).toBe(200)
    const { token, info } = (await response.json()) as ApiTokenCreated
    expect(token).toMatch(API_TOKEN_PATTERN)
    expect(info).toEqual({
      id: expect.any(Number),
      name: 'Máy ở nhà',
      scopes: ['pages:write'],
      lastUsedAt: null,
      revokedAt: null,
    })
    const rows = await db.select().from(apiTokens)
    expect(rows.map((row) => row.tokenHash)).toEqual([await sha256Hex(token)])
    expect(JSON.stringify(rows)).not.toContain(token)
    const listed = await (await callHub('/api/tokens', { jar })).text()
    expect(listed).not.toContain(token)
    expect(listed).not.toContain(rows[0]?.tokenHash)
    expect((await callHub('/api/pages', { token })).status).toBe(200)
  })

  it.each([
    ['no name', { name: ' ', scopes: ['pages:write'] }],
    ['a long name', { name: 'a'.repeat(61), scopes: ['pages:write'] }],
    ['no scope', { name: 'Máy', scopes: [] }],
    ['an unknown scope', { name: 'Máy', scopes: ['admin'] }],
    ['an unknown field', { name: 'Máy', scopes: ['pages:write'], expires: 1 }],
    ['no JSON', 'x'],
  ])('refuses %s', async (_case, body) => {
    const response = await create(body)
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe('bad_request')
    expect(await list()).toEqual([])
  })
})

describe('DELETE /api/tokens/:id', () => {
  it('ends the token at once and keeps it in the list', async () => {
    const other = await issueToken(db, ['pages:write'])
    const token = await issueToken(db, ['pages:write'])
    const id = (await list())[0]?.id
    const response = await callHub(`/api/tokens/${id}`, { method: 'DELETE', jar })
    expect(response.status).toBe(200)
    const { tokens } = (await response.json()) as ApiTokensResponse
    expect(tokens.map((info) => info.revokedAt !== null)).toEqual([true, false])
    expect((await callHub('/api/pages', { token })).status).toBe(401)
    expect((await callHub('/api/pages', { token: other })).status).toBe(200)

    // A second revocation keeps the time of the first.
    await db.update(apiTokens).set({ revokedAt: new Date(1000) })
    await callHub(`/api/tokens/${id}`, { method: 'DELETE', jar })
    expect((await list())[0]?.revokedAt).toBe(new Date(1000).toISOString())
  })

  it.each(['0', '999', 'abc', '1.5'])('answers 404 for %s', async (id) => {
    const response = await callHub(`/api/tokens/${id}`, { method: 'DELETE', jar })
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('token_not_found')
  })
})

it('needs the owner session and the hub origin', async () => {
  const body = { name: 'Máy', scopes: ['pages:write'] }
  expect((await callHub('/api/tokens')).status).toBe(401)
  expect((await callHub('/api/tokens', { method: 'POST', body })).status).toBe(401)
  const headers = { Origin: 'https://evil.test' }
  expect((await callHub('/api/tokens', { method: 'POST', jar, body, headers })).status).toBe(403)
  expect((await callHub('/api/tokens/1', { method: 'DELETE', jar, headers })).status).toBe(403)
  expect(await list()).toEqual([])
})
