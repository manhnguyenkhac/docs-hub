import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchGitHubUser } from './github-user.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubFetch(response: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return response()
  })
  return calls
}

const profile = { id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu', avatar_url: 'https://avatars.test/u/1001' }

describe('fetchGitHubUser', () => {
  it('reads GET /user once with the user token and maps the profile', async () => {
    const calls = stubFetch(() => Response.json({ ...profile, email: 'real@example.test' }))
    const info = await fetchGitHubUser('gho_fake_1')
    expect(info).toStrictEqual({
      user: {
        name: 'Chủ sở hữu',
        email: 'github-1001@docs-hub.invalid',
        image: 'https://avatars.test/u/1001',
        emailVerified: false,
      },
      data: profile,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.github.com/user')
    expect(calls[0]?.init?.redirect).toBe('manual')
    const headers = new Headers(calls[0]?.init?.headers)
    expect(headers.get('authorization')).toBe('Bearer gho_fake_1')
    expect(headers.get('user-agent')).toBe('docs-hub')
    expect(headers.get('x-github-api-version')).toBeTruthy()
  })

  it('never uses the GitHub email and falls back to the login for an empty name', async () => {
    stubFetch(() => Response.json({ id: 7, login: 'khach', name: '', avatar_url: null, email: 'khach@example.test' }))
    expect((await fetchGitHubUser('gho_fake_2'))?.user).toStrictEqual({
      name: 'khach',
      email: 'github-7@docs-hub.invalid',
      emailVerified: false,
    })
  })

  it.each([
    ['401', () => Response.json({ message: 'Bad credentials' }, { status: 401 })],
    ['a redirect', () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.test' } })],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
    ['an id that is not a number', () => Response.json({ ...profile, id: '1001' })],
    ['a missing login', () => Response.json({ id: 1001 })],
    [
      'a network error',
      () => {
        throw new TypeError('network down')
      },
    ],
  ])('returns null for %s', async (_name, response) => {
    stubFetch(response)
    expect(await fetchGitHubUser('gho_fake_3')).toBeNull()
  })

  it('returns null without calling GitHub when there is no token', async () => {
    const calls = stubFetch(() => Response.json(profile))
    expect(await fetchGitHubUser(undefined)).toBeNull()
    expect(calls).toHaveLength(0)
  })
})
