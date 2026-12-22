// Measurement-only scenarios for the owner sign-in (T2.2, D-47) and the access log (T4.8), run by github-cpu.ts. Better Auth calls the global
// fetch, so each scenario swaps it for the in-process fake GitHub and puts it back. Never imported by worker/index.ts.

import { accessLog, type Db } from '@docs-hub/db'
import { ACCESS_LOG_PAGE_SIZE } from '@docs-hub/shared'
import { type Auth, createAuth } from '../auth/auth.ts'
import type { AuthConfig } from '../auth/config.ts'
import { createApp } from '../index.ts'
import {
  beginSignIn,
  CookieJar,
  completeSignIn,
  type PendingSignIn,
  redirectOf,
  signIn,
  startSignIn,
  TEST_HUB_ORIGIN,
} from '../test/auth-flow.ts'
import { createFakeGitHubOAuth, type FakeGitHubOAuth } from '../test/fake-github-oauth.ts'

export const CONFIG: AuthConfig = {
  secret: 'measure-only-secret-0123456789-abcdefghij',
  baseURL: TEST_HUB_ORIGIN,
  githubClientId: 'Iv-measure-client',
  githubClientSecret: 'measure-client-secret',
  ownerGitHubId: '1001',
}
const OWNER = { id: 1001, login: 'owner', name: 'Owner' }

export interface AuthSetup {
  db: Db
  github: FakeGitHubOAuth
  auth: Auth
  /** The hub API wired to `auth`, built once like the Worker's default export. */
  app: ReturnType<typeof createApp>
  cookie: string
  /** Sign-ins started by the prepare step, each consumed by one auth-callback operation. */
  pending: { sign: PendingSignIn; code: string }[]
}

async function withFakeFetch<T>(github: FakeGitHubOAuth, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch
  globalThis.fetch = github.fetch as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = real
  }
}

const newAuth = (db: Db) => createAuth({ db, config: CONFIG, rateLimit: false })

export async function setupAuth(db: Db): Promise<AuthSetup> {
  const github = createFakeGitHubOAuth({ clientId: CONFIG.githubClientId, clientSecret: CONFIG.githubClientSecret })
  const auth = newAuth(db)
  const { jar } = await withFakeFetch(github, () => signIn((r) => auth.handler(r), github.issueCode(OWNER)))
  const cookie = jar.header()
  if (!(await auth.api.getSession({ headers: new Headers({ Cookie: cookie }) }))) {
    throw new Error('measure sign-in failed')
  }
  const app = createApp(() => ({ ok: true, auth, config: CONFIG }))
  return { db, github, auth, app, cookie, pending: [] }
}

/** Work done before a profiled request, so the profile holds only the scenario's own request. */
export const AUTH_PREPARE: Record<string, (s: AuthSetup, repeat: number) => Promise<void>> = {
  // More rows than an answer has, each with the longest path the gate writes.
  'access-log': async ({ db }) => {
    await db.delete(accessLog)
    const row = { slug: 'cai-dat', kind: 'owner', path: `/${'x'.repeat(199)}` } as const
    for (let i = 0; i <= ACCESS_LOG_PAGE_SIZE; i++) await db.insert(accessLog).values(row)
  },
  'auth-callback': async (s, repeat) => {
    s.pending = []
    for (let i = 0; i < repeat; i++) {
      s.pending.push({ sign: await beginSignIn((r) => s.auth.handler(r)), code: s.github.issueCode(OWNER) })
    }
  },
}

export const AUTH_SCENARIOS: Record<string, (s: AuthSetup) => Promise<unknown>> = {
  // A protected request in a warm isolate: Hono, the owner middleware and one session lookup in D1.
  'api-me': async (s) => {
    const response = await s.app.request(`${TEST_HUB_ORIGIN}/api/me`, { headers: { Cookie: s.cookie } }, {})
    if (response.status !== 200) throw new Error(`/api/me answered ${response.status}`)
    return response.json()
  },
  // The same, plus a full answer of the access log.
  'access-log': async (s) => {
    const bindings = { DB: s.db.$client }
    const headers = { Cookie: s.cookie }
    const response = await s.app.request(`${TEST_HUB_ORIGIN}/api/access-log`, { headers }, bindings)
    if (response.status !== 200) throw new Error(`/api/access-log answered ${response.status}`)
    return response.json()
  },
  'auth-get-session': (s) => s.auth.api.getSession({ headers: new Headers({ Cookie: s.cookie }) }),
  // The first request of a new isolate: build Better Auth, then read the session.
  'auth-cold': (s) => newAuth(s.db).api.getSession({ headers: new Headers({ Cookie: s.cookie }) }),
  // The first request of a sign-in: POST /sign-in/social (encrypted state cookie, GitHub URL; no D1 write).
  'auth-sign-in-start': async (s) => {
    const response = await startSignIn((r) => s.auth.handler(r), new CookieJar())
    if (response.status !== 200) throw new Error(`sign-in/social answered ${response.status}`)
    return response.json()
  },
  // The second request: GET /callback/github (state check, token exchange and GET /user against the in-process fake,
  // owner check, session row). The fake's own work is included, so this slightly overstates production.
  'auth-callback': async (s) => {
    const next = s.pending.pop()
    if (!next) throw new Error('auth-callback needs POST /prepare/auth-callback first')
    const response = await withFakeFetch(s.github, () => completeSignIn((r) => s.auth.handler(r), next.sign, next.code))
    const target = redirectOf(response)
    if (target.pathname !== '/' || target.search) throw new Error(`callback went to ${target.pathname}${target.search}`)
  },
}
