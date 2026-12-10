import { describe, expect, it } from 'vitest'
import { NOT_OWNER, ownerOnly } from './owner.ts'

const check = ownerOnly('1001')
const github = (profile?: Record<string, unknown>) => ({
  source: { method: 'oauth', oauth: { providerId: 'github', profile } },
})

describe('ownerOnly', () => {
  it('allows the owner id as a number or a string', () => {
    expect(check(github({ id: 1001, login: 'chu-so-huu' }))).toBeUndefined()
    expect(check(github({ id: '1001' }))).toBeUndefined()
  })

  it("refuses another id, even with the owner's login", () => {
    expect(check(github({ id: 1002, login: 'chu-so-huu' }))).toStrictEqual({ error: NOT_OWNER })
    expect(check(github({ id: 10010 }))).toStrictEqual({ error: NOT_OWNER })
    expect(check(github({ id: '1001 ' }))).toStrictEqual({ error: NOT_OWNER })
  })

  it('refuses a missing profile or id', () => {
    expect(check(github())).toStrictEqual({ error: NOT_OWNER })
    expect(check(github({ login: 'chu-so-huu' }))).toStrictEqual({ error: NOT_OWNER })
    expect(check(github({ id: null }))).toStrictEqual({ error: NOT_OWNER })
  })

  it('refuses other providers and methods', () => {
    expect(
      check({ source: { method: 'oauth', oauth: { providerId: 'google', profile: { id: 1001 } } } }),
    ).toStrictEqual({
      error: NOT_OWNER,
    })
    expect(check({ source: { method: 'email-password' } })).toStrictEqual({ error: NOT_OWNER })
    expect(check({ source: { method: 'anonymous', oauth: undefined } })).toStrictEqual({ error: NOT_OWNER })
  })
})
