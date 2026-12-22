// Test helper only: the hub API wired to a fake content repo, called with the owner's session like the SPA does.

import { env, exports } from 'cloudflare:workers'
import {
  createDb,
  kvCache,
  pageAccess,
  pages,
  pageVersions,
  shareLinks,
  syncChunks,
  syncSnapshots,
  user,
  verification,
} from '@docs-hub/db'
import type { HubFetch } from '@docs-hub/shared'
import { vi } from 'vitest'
import { getAuthState } from '../auth/index.ts'
import type { ContentDeps } from '../content/deps.ts'
import { createApp } from '../index.ts'
import { signIn, TEST_HUB_ORIGIN } from './auth-flow.ts'
import type { FakeContentRepo } from './fake-content-repo.ts'
import { createFakeGitHubOAuth } from './fake-github-oauth.ts'

const OWNER = { id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu', avatar_url: 'https://avatars.test/u/1001' }

export async function clearContentTables(): Promise<void> {
  const db = createDb(env.DB)
  const tables = [user, verification, pages, pageVersions, pageAccess, shareLinks, syncSnapshots, syncChunks, kvCache]
  const [first, ...rest] = tables.map((table) => db.delete(table))
  if (first) await db.batch([first, ...rest])
}

export interface ContentApp {
  /** Any request with the owner's cookie and the hub's Origin; `fetch` of the publish client fits as it is. */
  hub: (path: string, init?: RequestInit) => Promise<Response>
  /** Sends `body` as JSON. */
  send(method: string, path: string, body: unknown): Promise<Response>
  client: HubFetch
}

/** Signs the owner in and builds the API on `content`; `deps` replaces the content routes' dependencies. */
export async function createContentApp(content: FakeContentRepo, deps?: ContentDeps): Promise<ContentApp> {
  const github = createFakeGitHubOAuth({ clientId: 'Iv-test-client', clientSecret: 'test-client-secret' })
  vi.stubGlobal('fetch', github.fetch)
  const { jar } = await signIn((request) => exports.default.fetch(request), github.issueCode(OWNER))
  vi.unstubAllGlobals()
  const now = () => Date.now()
  const app = createApp(
    getAuthState,
    { contentRepo: () => content.repo, now },
    deps ?? { pageRepo: () => content.pageRepo, now },
  )
  const hub: ContentApp['hub'] = async (path, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set('Cookie', jar.header())
    headers.set('Origin', TEST_HUB_ORIGIN)
    // Browsers and Node send it with every text body; workerd does not add it to a Request made in a test.
    if (typeof init.body === 'string' && !headers.has('Content-Length')) {
      headers.set('Content-Length', String(new TextEncoder().encode(init.body).byteLength))
    }
    return app.fetch(new Request(TEST_HUB_ORIGIN + path, { ...init, headers }), env)
  }
  return {
    hub,
    client: hub,
    send: (method, path, body) =>
      hub(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }
}

/** Status and code of an error answer, and its site problems when it lists them. */
export async function errorOf(response: Response): Promise<{ status: number; code: string; problems?: unknown }> {
  const { code, problems } = ((await response.json()) as { error: { code: string; problems?: unknown } }).error
  return { status: response.status, code, ...(problems === undefined ? {} : { problems }) }
}
