import { createDb, type Db } from '@docs-hub/db'
import { parseContentRepoEnv } from '../catalog/content-repo.ts'
import { getGitHubApp } from '../github/index.ts'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'
import { createGitHubPageRepo, type PageRepo } from './page-repo.ts'

/** What the publish, version and blob routes work with; tests pass a fake content repo. */
export interface ContentDeps {
  /** The content repo client for one request; throws GitHubAppConfigError when the App is not configured. */
  pageRepo(env: Env, db: Db): PageRepo
  now(): number
}

export const defaultContentDeps: ContentDeps = {
  pageRepo: (env, db) => createGitHubPageRepo(getGitHubApp(env, createD1KvCache(db)), parseContentRepoEnv(env)),
  now: () => Date.now(),
}

/** The database and the content repo client of one request. */
export function openContent(deps: ContentDeps, env: Env): { db: Db; repo: PageRepo } {
  const db = createDb(env.DB)
  return { db, repo: deps.pageRepo(env, db) }
}
