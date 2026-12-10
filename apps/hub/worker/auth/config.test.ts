import { describe, expect, it } from 'vitest'
import { AuthConfigError, emailForGitHubId, parseAuthEnv } from './config.ts'

const valid = {
  BETTER_AUTH_SECRET: 'test-only-secret-0123456789-abcdefghijklmnop',
  BETTER_AUTH_URL: 'https://hub.test',
  GITHUB_APP_CLIENT_ID: 'Iv-test-client',
  GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
  OWNER_GITHUB_ID: '1001',
}

function errorOf(env: unknown): Error {
  try {
    parseAuthEnv(env)
  } catch (error) {
    return error as Error
  }
  throw new Error('expected parseAuthEnv to throw')
}

describe('parseAuthEnv', () => {
  it('builds the sign-in config from valid env values', () => {
    expect(parseAuthEnv({ ...valid, OTHER: 'x' })).toStrictEqual({
      secret: valid.BETTER_AUTH_SECRET,
      baseURL: 'https://hub.test',
      githubClientId: 'Iv-test-client',
      githubClientSecret: 'test-client-secret',
      ownerGitHubId: '1001',
    })
  })

  it('accepts an origin with a trailing slash and http only for localhost', () => {
    expect(parseAuthEnv({ ...valid, BETTER_AUTH_URL: 'https://hub.test/' }).baseURL).toBe('https://hub.test')
    expect(parseAuthEnv({ ...valid, BETTER_AUTH_URL: 'http://localhost:5173' }).baseURL).toBe('http://localhost:5173')
    expect(parseAuthEnv({ ...valid, BETTER_AUTH_URL: 'http://127.0.0.1:5173/' }).baseURL).toBe('http://127.0.0.1:5173')
  })

  it.each([
    'http://hub.test',
    'https://hub.test/api',
    'https://hub.test/?x=1',
    'https://user:pw@hub.test',
    'hub.test',
    'ftp://hub.test',
  ])('rejects BETTER_AUTH_URL %s', (url) => {
    expect(errorOf({ ...valid, BETTER_AUTH_URL: url }).message).toBe('Sign-in is not configured: BETTER_AUTH_URL')
  })

  it.each(['0', '01', 'abc', '-1', '1.5', ''])('rejects OWNER_GITHUB_ID %j', (id) => {
    expect(errorOf({ ...valid, OWNER_GITHUB_ID: id }).message).toBe('Sign-in is not configured: OWNER_GITHUB_ID')
  })

  it('names missing or invalid variables without echoing their values', () => {
    const error = errorOf({ BETTER_AUTH_SECRET: 'short-secret-looking-value', GITHUB_APP_CLIENT_SECRET: '' })
    expect(error).toBeInstanceOf(AuthConfigError)
    expect(error.message).toBe(
      'Sign-in is not configured: BETTER_AUTH_SECRET, BETTER_AUTH_URL, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, OWNER_GITHUB_ID',
    )
    expect(error.message).not.toContain('short-secret-looking-value')
    expect(() => parseAuthEnv(undefined)).toThrow(AuthConfigError)
  })

  it.each([
    ['BETTER_AUTH_SECRETS', '1:another-secret-0123456789-abcdefghijklmnop'],
    ['BETTER_AUTH_TRUSTED_ORIGINS', 'https://evil.test'],
    ['BETTER_AUTH_TELEMETRY', 'true'],
  ])('refuses %s, which Better Auth would read past these settings', (name, value) => {
    const error = errorOf({ ...valid, [name]: value })
    expect(error).toBeInstanceOf(AuthConfigError)
    expect(error.message).toBe(`Sign-in refuses these variables: ${name}`)
    expect(error.message).not.toContain(value)
  })
})

describe('emailForGitHubId', () => {
  it('derives an undeliverable address from the numeric id', () => {
    expect(emailForGitHubId('1001')).toBe('github-1001@docs-hub.invalid')
  })
})
