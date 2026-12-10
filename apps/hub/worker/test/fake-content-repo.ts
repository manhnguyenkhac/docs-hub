// Test and measurement helper only: never imported by worker/index.ts.
// An in-memory docs-hub-content served through the GitHub REST endpoints that catalog/content-repo.ts calls. Every
// push makes a new commit on `main`; a page folder's tree SHA is derived from its content, so equal content gives an
// equal SHA, as in git.

import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { type ContentRepo, type ContentRepoName, createGitHubContentRepo } from '../catalog/content-repo.ts'

/** A page folder: page.json (an object is serialised, a string is used as is, null means no page.json) and the rest. */
export interface FakePage {
  meta: Record<string, unknown> | string | null
  /** Stands for the files of `site/`; change it to change the tree without touching page.json. */
  site?: string
}

interface Commit {
  sha: string
  message: string
  pages: Map<string, { treeSha: string; pageJson: string | null }>
}

export interface FakeContentRepo {
  readonly repoName: ContentRepoName
  /** The client under test, wired to this fake. */
  readonly repo: ContentRepo
  readonly headSha: string
  /** GitHub REST paths (with query) requested so far. */
  readonly requests: string[]
  /** Adds (`FakePage`) or removes (`null`) page folders in a new commit on main; returns its SHA. */
  push(message: string, changes: Record<string, FakePage | null>): Promise<string>
  /** Adds a folder entry that is not a page (a file, or a folder with an invalid slug) in a new commit. */
  pushOtherEntry(name: string, type: 'file' | 'dir'): Promise<string>
  /** The next request answers `status` (and a GitHub-style error body). */
  failNext(status: number): void
  /** Points main at an earlier commit of this fake (measurement replays prepared commits). */
  moveHead(sha: string): void
  /** Handles one GitHub REST request: `Pick<GitHubApp, 'request'>`. */
  request(path: string, init?: RequestInit): Promise<Response>
}

async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function createFakeContentRepo(
  repoName: ContentRepoName = { owner: 'owner-test', name: 'docs-hub-content' },
): FakeContentRepo {
  const commits = new Map<string, Commit>()
  const others = new Map<string, 'file' | 'dir'>()
  const requests: string[] = []
  let head: Commit = { sha: '0'.repeat(40), message: 'Initial commit', pages: new Map() }
  let counter = 0
  let nextFailure: number | undefined
  commits.set(head.sha, head)

  async function newCommit(message: string, pages: Commit['pages']): Promise<string> {
    counter += 1
    const commit = { sha: await sha1Hex(`commit ${counter} ${message}`), message, pages }
    commits.set(commit.sha, commit)
    head = commit
    return commit.sha
  }

  const api = new Hono().basePath(`/repos/${repoName.owner}/${repoName.name}`)

  api.use(async (c, next) => {
    requests.push(new URL(c.req.url).pathname + new URL(c.req.url).search)
    if (nextFailure !== undefined) {
      const status = nextFailure
      nextFailure = undefined
      return c.json({ message: 'failure' }, status as ContentfulStatusCode)
    }
    await next()
  })

  api.get('/branches/main', (c) =>
    c.json({
      name: 'main',
      commit: { sha: head.sha, commit: { message: head.message, tree: { sha: 'f'.repeat(40) } } },
    }),
  )

  api.get('/contents/pages', (c) => {
    const commit = commits.get(c.req.query('ref') ?? '')
    if (!commit) return c.json({ message: 'No commit found for the ref' }, 404)
    const entries = [...commit.pages].map(([slug, page]) => ({ type: 'dir', name: slug, sha: page.treeSha }))
    for (const [name, type] of others) entries.push({ type, name, sha: 'e'.repeat(40) })
    if (entries.length === 0) return c.json({ message: 'Not Found' }, 404)
    return c.json(entries.map((entry) => ({ ...entry, path: `pages/${entry.name}`, size: 0 })))
  })

  api.get('/contents/pages/:slug/page.json', (c) => {
    const page = commits.get(c.req.query('ref') ?? '')?.pages.get(c.req.param('slug'))
    if (!page || page.pageJson === null) return c.json({ message: 'Not Found' }, 404)
    if (c.req.header('accept') !== 'application/vnd.github.raw+json') return c.json({ message: 'raw only' }, 415)
    return c.body(page.pageJson, 200, { 'content-type': 'application/vnd.github.raw+json; charset=utf-8' })
  })

  const request = async (path: string, init: RequestInit = {}) =>
    api.fetch(new Request(`https://api.github.test${path}`, init))

  return {
    repoName,
    repo: createGitHubContentRepo({ request }, repoName),
    get headSha() {
      return head.sha
    },
    requests,
    async push(message, changes) {
      const pages = new Map(head.pages)
      for (const [slug, page] of Object.entries(changes)) {
        if (page === null) {
          pages.delete(slug)
          continue
        }
        const pageJson = page.meta === null || typeof page.meta === 'string' ? page.meta : JSON.stringify(page.meta)
        pages.set(slug, { treeSha: await sha1Hex(JSON.stringify([pageJson, page.site ?? ''])), pageJson })
      }
      return newCommit(message, pages)
    },
    async pushOtherEntry(name, type) {
      others.set(name, type)
      return newCommit(`add ${name}`, new Map(head.pages))
    },
    failNext(status) {
      nextFailure = status
    },
    moveHead(sha) {
      const commit = commits.get(sha)
      if (!commit) throw new Error('unknown commit')
      head = commit
    },
    request,
  }
}

/** A valid page.json with invented content; `overrides` replace fields. */
export function pageMeta(title: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title, type: 'runbook', project: 'Dự án A', status: 'active', tags: ['mẫu'], ...overrides }
}
