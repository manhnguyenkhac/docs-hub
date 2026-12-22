// Test and demo helper only: never imported by worker/index.ts. An in-memory GitHub for the OAuth sign-in flow: the token
// exchange (POST github.com/login/oauth/access_token) and GET api.github.com/user. Any other URL throws, so a test
// can never reach the real network. Install with `vi.stubGlobal('fetch', fake.fetch)`.

export interface FakeGitHubProfile {
  id: number
  login: string
  name?: string | null
  avatar_url?: string | null
}

export interface RecordedRequest {
  method: string
  url: string
  body: URLSearchParams | null
  headers: Headers
}

export interface FakeGitHubOAuth {
  /** A one-time authorization code that signs in as `profile`. */
  issueCode(profile: FakeGitHubProfile): string
  /** A user access token for `profile` obtained outside the hub's flow (e.g. by another app). */
  issueAccessToken(profile: FakeGitHubProfile): string
  /** Every request made through `fetch`, in order. */
  readonly requests: RecordedRequest[]
  /** Raw tokens handed out so far, to check none of them reaches the database. */
  readonly issuedTokens: string[]
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export function createFakeGitHubOAuth(client: { clientId: string; clientSecret: string }): FakeGitHubOAuth {
  const codes = new Map<string, FakeGitHubProfile>()
  const tokens = new Map<string, FakeGitHubProfile>()
  const requests: RecordedRequest[] = []
  const issuedTokens: string[] = []
  let counter = 0

  function clientOf(request: Request, body: URLSearchParams): { id: string | null; secret: string | null } {
    const basic = request.headers.get('authorization')?.match(/^Basic (.+)$/i)?.[1]
    if (basic) {
      const [id = null, secret = null] = atob(basic).split(':').map(decodeURIComponent)
      return { id, secret }
    }
    return { id: body.get('client_id'), secret: body.get('client_secret') }
  }

  async function exchange(request: Request, body: URLSearchParams): Promise<Response> {
    const { id, secret } = clientOf(request, body)
    if (id !== client.clientId || secret !== client.clientSecret)
      return Response.json({ error: 'incorrect_client_credentials' })
    const profile = codes.get(body.get('code') ?? '')
    if (!profile || body.get('grant_type') !== 'authorization_code' || !body.get('code_verifier')) {
      return Response.json({ error: 'bad_verification_code' })
    }
    codes.delete(body.get('code') ?? '')
    counter++
    const access = `gho_fake_${counter}`
    const refresh = `ghr_fake_${counter}`
    tokens.set(access, profile)
    issuedTokens.push(access, refresh)
    return Response.json({
      access_token: access,
      token_type: 'bearer',
      scope: '',
      expires_in: 28_800,
      refresh_token: refresh,
      refresh_token_expires_in: 15_811_200,
    })
  }

  return {
    requests,
    issuedTokens,
    issueCode(profile) {
      counter++
      const code = `code-${counter}`
      codes.set(code, profile)
      return code
    },
    issueAccessToken(profile) {
      counter++
      const token = `gho_other_app_${counter}`
      tokens.set(token, profile)
      return token
    },
    async fetch(input, init) {
      const request = new Request(input, init)
      const text = request.method === 'POST' ? await request.clone().text() : ''
      const body = request.method === 'POST' ? new URLSearchParams(text) : null
      requests.push({ method: request.method, url: request.url, body, headers: request.headers })
      if (request.method === 'POST' && request.url === 'https://github.com/login/oauth/access_token') {
        return exchange(request, body ?? new URLSearchParams())
      }
      if (request.method === 'GET' && request.url === 'https://api.github.com/user') {
        const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1] ?? ''
        const profile = tokens.get(token)
        if (!profile) return Response.json({ message: 'Bad credentials' }, { status: 401 })
        return Response.json({ name: null, avatar_url: null, ...profile, email: `${profile.login}@example.test` })
      }
      throw new Error(`fake GitHub: unexpected ${request.method} ${request.url}`)
    },
  }
}
