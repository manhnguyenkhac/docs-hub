import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { type AuthState, getAuthState } from './index.ts'

const settings = {
  BETTER_AUTH_SECRET: 'test-only-secret-0123456789-abcdefghijklmnop',
  BETTER_AUTH_URL: 'https://hub.test',
  GITHUB_APP_CLIENT_ID: 'Iv-test-client',
  GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
  OWNER_GITHUB_ID: '1001',
}

function envWith(overrides: Record<string, unknown> = {}): Env {
  return { ...env, ...settings, ...overrides } as unknown as Env
}

function authOf(state: AuthState) {
  if (!state.ok) throw new Error(state.reason)
  return state.auth
}

describe('getAuthState', () => {
  it('reuses the instance while the settings and the D1 binding stay the same', () => {
    const first = authOf(getAuthState(envWith()))
    expect(authOf(getAuthState(envWith()))).toBe(first)
  })

  it('builds a new instance when a setting changes', () => {
    const first = authOf(getAuthState(envWith()))
    const changed = authOf(getAuthState(envWith({ OWNER_GITHUB_ID: '3003' })))
    expect(changed).not.toBe(first)
    expect(getAuthState(envWith({ OWNER_GITHUB_ID: '3003' }))).toMatchObject({ config: { ownerGitHubId: '3003' } })
  })

  it('builds a new instance when the D1 binding changes', () => {
    const first = authOf(getAuthState(envWith()))
    const otherDb = { prepare: env.DB.prepare.bind(env.DB) }
    expect(authOf(getAuthState(envWith({ DB: otherDb })))).not.toBe(first)
  })

  it('reports missing settings by name instead of throwing', () => {
    const state = getAuthState(envWith({ BETTER_AUTH_SECRET: undefined, OWNER_GITHUB_ID: 'abc' }))
    expect(state).toStrictEqual({
      ok: false,
      reason: 'Sign-in is not configured: BETTER_AUTH_SECRET, OWNER_GITHUB_ID',
    })
  })

  it('rethrows errors that are not about the settings', () => {
    const broken = new Proxy(envWith(), {
      get() {
        throw new TypeError('binding unavailable')
      },
    })
    expect(() => getAuthState(broken)).toThrow(TypeError)
  })
})
