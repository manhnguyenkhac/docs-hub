import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { verifyRs256Jwt } from '../../../../apps/hub/worker/test/fake-github-api.ts'

// GitHub and Cloudflare on localhost, as far as the setup asks them. Invented data only.

export const APP_ID = '123456'
export const CLIENT_ID = 'Iv23test0000client00'
export const OWNER = 'owner-test'
export const HUB = 'https://docs-hub.acct-test.workers.dev'
export const ACCOUNT = 'ab'.repeat(16)
export const PROJECT = 'pages-test'

export interface FakeApiState {
  app: {
    slug: string
    client_id: string
    owner: { login: string; id: number; type: string }
    permissions: Record<string, string>
    events: string[]
  }
  /** Status of GET /apps/{slug} without signing in: 404 for a private App. */
  publicStatus: number
  hook: { url?: string; content_type?: string; insecure_ssl?: string; secret?: string } | null
  hookPatchStatus: number
  installation: {
    id: number
    repository_selection: string
    suspended_at: string | null
    permissions: Record<string, string>
    events: string[]
  }
  /** Repos the App is installed on. */
  repos: Record<string, { private: boolean }>
  clientSecret: string
  /** Overrides GitHub's answer to the client secret check (404 accepted, 401 refused). */
  clientSecretStatus?: number
  pagesStatus: number
  pagesProject: unknown
}

export function defaultApiState(): FakeApiState {
  const permissions = { contents: 'write', metadata: 'read', actions: 'read' }
  return {
    app: {
      slug: 'docs-hub-bot',
      client_id: CLIENT_ID,
      owner: { login: OWNER, id: 4242, type: 'User' },
      permissions: { ...permissions },
      events: ['push'],
    },
    publicStatus: 404,
    hook: { url: `${HUB}/api/github/webhook`, content_type: 'json', insecure_ssl: '0' },
    hookPatchStatus: 200,
    installation: {
      id: 777,
      repository_selection: 'selected',
      suspended_at: null,
      permissions: { ...permissions },
      events: ['push'],
    },
    repos: { [`${OWNER}/docs-hub-content`]: { private: true }, [`${OWNER}/docs-hub-backup`]: { private: true } },
    clientSecret: randomBytes(20).toString('hex'),
    pagesStatus: 200,
    pagesProject: {
      production_branch: 'main',
      deployment_configs: { preview: { fail_open: false }, production: { fail_open: false } },
    },
  }
}

type Answer = [status: number, body?: unknown]

export class FakeApis {
  state = defaultApiState()
  /** `METHOD /path` of every request. */
  requests: string[] = []
  /** Everything used to sign in, which must never be shown. */
  credentials = new Set<string>()
  readonly cloudflareToken = `cf-${randomBytes(16).toString('hex')}`
  readonly #installationToken = `ghs_${randomBytes(18).toString('hex')}`
  readonly #publicKey: CryptoKey
  readonly #server: Server

  constructor(publicKey: CryptoKey) {
    this.#publicKey = publicKey
    this.#server = createServer((req, res) => {
      this.#answer(req).then(
        ([status, body = {}]) =>
          res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)),
        (error) => res.writeHead(500).end(String(error)),
      )
    })
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve))
    return this
  }

  stop(): Promise<unknown> {
    this.#server.closeAllConnections()
    return new Promise((resolve) => this.#server.close(resolve))
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  async #isApp(authorization: string): Promise<boolean> {
    const jwt = /^Bearer (.+)$/.exec(authorization)?.[1]
    if (!jwt) return false
    try {
      const { payload } = await verifyRs256Jwt(jwt, this.#publicKey)
      return payload.iss === APP_ID
    } catch {
      return false
    }
  }

  async #answer(req: IncomingMessage): Promise<Answer> {
    const { state } = this
    const authorization = req.headers.authorization ?? ''
    const route = `${req.method} ${req.url}`
    const body = await text(req)
    this.requests.push(route)
    if (authorization) this.credentials.add(authorization.replace(/^\w+ /, ''))

    if (route === `GET /cloudflare/client/v4/accounts/${ACCOUNT}/pages/projects/${PROJECT}`) {
      if (authorization !== `Bearer ${this.cloudflareToken}`) return [403, { success: false }]
      return [state.pagesStatus, { success: true, result: state.pagesProject }]
    }
    if (route === `GET /github/apps/${state.app.slug}`) return [authorization ? 400 : state.publicStatus, state.app]
    if (route === `POST /github/applications/${state.app.client_id}/token`) {
      const expected = Buffer.from(`${state.app.client_id}:${state.clientSecret}`).toString('base64')
      return [state.clientSecretStatus ?? (authorization === `Basic ${expected}` ? 404 : 401)]
    }
    const [, repoName, rest] = /^GET \/github\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(route) ?? []
    const repo = repoName === undefined ? undefined : state.repos[repoName]
    if (repoName !== undefined && rest !== '/installation') {
      if (authorization !== `Bearer ${this.#installationToken}`) return [401]
      if (!repo) return [404]
      if (rest === undefined) return [200, repo]
      return rest === '/branches/main' ? [200, { commit: { sha: 'c'.repeat(40), commit: { message: 'm' } } }] : [404]
    }

    if (!(await this.#isApp(authorization))) return [401]
    if (repoName !== undefined) return repo ? [200, state.installation] : [404]
    if (route === 'GET /github/app') return [200, state.app]
    if (route === 'GET /github/app/hook/config') {
      return state.hook ? [200, { ...state.hook, secret: state.hook.secret ? '********' : undefined }] : [404]
    }
    if (route === 'PATCH /github/app/hook/config') {
      if (state.hookPatchStatus !== 200) return [state.hookPatchStatus]
      state.hook = { ...state.hook, ...JSON.parse(body) }
      return [200, { ...state.hook, secret: '********' }]
    }
    if (route === `POST /github/app/installations/${state.installation.id}/access_tokens`) {
      const expires_at = new Date(Date.now() + 3_600_000).toISOString()
      return [201, { token: this.#installationToken, expires_at }]
    }
    return [404]
  }
}

/** A fetch that reaches only the fakes at `origin`. */
export function fetchFrom(origin: string) {
  return (url: string, init?: RequestInit): Promise<Response> => {
    const { origin: host, pathname } = new URL(url)
    if (host === 'https://api.github.com') return fetch(`${origin}/github${pathname}`, init)
    if (host === 'https://api.cloudflare.com') return fetch(`${origin}/cloudflare${pathname}`, init)
    throw new Error('a test tried to reach the network')
  }
}
