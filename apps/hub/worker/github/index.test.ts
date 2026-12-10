import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMemoryKvCache, type KvCache } from '../lib/kv-cache.ts'
import { createFakeGitHubApi, generateTestAppKey, type TestAppKey } from '../test/fake-github-api.ts'
import { GitHubAppConfigError, getGitHubApp, parseGitHubAppEnv } from './index.ts'

let appKey: TestAppKey

beforeAll(async () => {
  appKey = await generateTestAppKey()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function countingCache(): KvCache & { gets: number } {
  const inner = createMemoryKvCache()
  const cache = {
    gets: 0,
    get(key: string) {
      cache.gets++
      return inner.get(key)
    },
    put: inner.put,
    delete: inner.delete,
  }
  return cache
}

describe('parseGitHubAppEnv', () => {
  it('builds a client config from valid env values', () => {
    const env = { GITHUB_APP_ID: '123', GITHUB_APP_INSTALLATION_ID: '456', GITHUB_APP_PRIVATE_KEY: 'pem', OTHER: 'x' }
    expect(parseGitHubAppEnv(env)).toStrictEqual({ appId: '123', installationId: '456', privateKeyPem: 'pem' })
  })

  it('names missing or invalid variables without echoing their values', () => {
    const error = (() => {
      try {
        parseGitHubAppEnv({ GITHUB_APP_ID: 'secret-looking-value', GITHUB_APP_PRIVATE_KEY: '' })
      } catch (e) {
        return e
      }
    })()
    expect(error).toBeInstanceOf(GitHubAppConfigError)
    const message = (error as Error).message
    expect(message).toBe(
      'GitHub App is not configured: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY',
    )
    expect(message).not.toContain('secret-looking-value')
    expect(() => parseGitHubAppEnv(undefined)).toThrow(GitHubAppConfigError)
  })
})

describe('getGitHubApp', () => {
  function stubGitHub(installationId: string) {
    const fake = createFakeGitHubApi({ appId: '11', installationId, publicKey: appKey.publicKey, now: Date.now })
    vi.stubGlobal('fetch', (input: string, init: RequestInit) => fake.fetch(input, init))
    return fake
  }

  it('shares the isolate state across calls with the same env', async () => {
    const env = { GITHUB_APP_ID: '11', GITHUB_APP_INSTALLATION_ID: '21', GITHUB_APP_PRIVATE_KEY: appKey.privateKeyPem }
    const fake = stubGitHub('21')
    expect(await getGitHubApp(env, countingCache()).installationToken()).toBe('ghs_fake_1')
    const second = countingCache()
    expect(await getGitHubApp({ ...env }, second).installationToken()).toBe('ghs_fake_1')
    expect(second.gets).toBe(0)
    expect(fake.mintCount).toBe(1)
  })

  it('starts a fresh state when GITHUB_APP_INSTALLATION_ID changes', async () => {
    const env = { GITHUB_APP_ID: '11', GITHUB_APP_INSTALLATION_ID: '31', GITHUB_APP_PRIVATE_KEY: appKey.privateKeyPem }
    stubGitHub('31')
    await getGitHubApp(env, countingCache()).installationToken()
    const fake = stubGitHub('32')
    const cache = countingCache()
    expect(await getGitHubApp({ ...env, GITHUB_APP_INSTALLATION_ID: '32' }, cache).installationToken()).toBe(
      'ghs_fake_1',
    )
    expect(cache.gets).toBe(1)
    expect(fake.mintCount).toBe(1)
  })
})
