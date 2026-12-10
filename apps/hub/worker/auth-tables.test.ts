// Better Auth compatibility of the auth tables in packages/db (D-19). Better Auth's drizzle adapter compares the
// Drizzle schema with the fields it needs and throws a SchemaMismatchError on the first call when one is missing.

import { env } from 'cloudflare:workers'
import { account, createDb, session, user, verification } from '@docs-hub/db'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { betterAuth } from 'better-auth/minimal'
import { describe, expect, it } from 'vitest'

const authWith = (schema: Record<string, unknown>) =>
  betterAuth({
    baseURL: 'https://hub.test',
    secret: 'test-only-secret-0123456789-abcdefghijklmnop',
    telemetry: { enabled: false },
    database: drizzleAdapter(createDb(env.DB), { provider: 'sqlite', schema }),
  })

describe('Better Auth tables', () => {
  it('passes the Better Auth 1.7 schema check', async () => {
    const auth = authWith({ user, session, account, verification })
    await expect(auth.api.getSession({ headers: new Headers() })).resolves.toBeNull()
  })

  it('fails the schema check when a table is missing', async () => {
    const auth = authWith({ user, session, account })
    await expect(auth.api.getSession({ headers: new Headers() })).rejects.toThrow(/verification/)
  })

  it('stores a user, account, session and verification value', async () => {
    const auth = authWith({ user, session, account, verification })
    const ctx = await auth.$context
    const created = await ctx.internalAdapter.createOAuthUser(
      { name: 'Chủ sở hữu', email: 'owner@example.test', emailVerified: true },
      { providerId: 'github', accountId: '1001' },
    )
    expect(created.user.id).toBeTruthy()

    const newSession = await ctx.internalAdapter.createSession(created.user.id)
    const found = await ctx.internalAdapter.findSession(newSession.token)
    expect(found?.user.id).toBe(created.user.id)
    expect(found?.session.expiresAt).toBeInstanceOf(Date)
    expect(found?.session.expiresAt.getTime()).toBeGreaterThan(Date.now())

    const accounts = await ctx.internalAdapter.findAccounts(created.user.id)
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ providerId: 'github', accountId: '1001' })

    await ctx.internalAdapter.createVerificationValue({
      identifier: 'test-state',
      value: 'gia-tri-thu',
      expiresAt: new Date(Date.now() + 60_000),
    })
    expect((await ctx.internalAdapter.findVerificationValue('test-state'))?.value).toBe('gia-tri-thu')
  })
})
