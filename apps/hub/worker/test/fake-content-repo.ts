// Test, measurement and demo helper only: never imported by worker/index.ts.
// An in-memory docs-hub-content: a small git object store (blobs, trees, commits and the branch `main`, with git's own
// SHA-1 ids) behind the GitHub REST endpoints that catalog/content-repo.ts, content/page-repo.ts and
// backup/backup-repo.ts call. Refusals (unknown blob, malformed path, non-fast-forward, empty repo) answer like GitHub
// does.

import { type Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { type ContentRepo, type ContentRepoName, createGitHubContentRepo } from '../catalog/content-repo.ts'
import { createGitHubPageRepo, type PageRepo } from '../content/page-repo.ts'
import { base64Decode } from '../lib/base64url.ts'

/** A page folder: page.json (an object is serialised, a string is used as is, null means no page.json) and the rest. */
export interface FakePage {
  meta: Record<string, unknown> | string | null
  /** Text of `site/index.html`; change it to change the tree without touching page.json. */
  site?: string
  /** More files, by path in the page folder (`site/app.js`, `snapshot.json`…). */
  files?: Record<string, string | Uint8Array>
}

export interface FakeFailure {
  headers?: Record<string, string>
  /** Only a request whose `METHOD /path?query` contains this text fails; the others are answered normally. */
  on?: string
}

type Entry = { mode: '100644' | '040000'; type: 'blob' | 'tree'; sha: string }
type Tree = Map<string, Entry>

interface Commit {
  sha: string
  message: string
  tree: string
  parents: string[]
  committedAt: string
}

export interface FakeContentRepo {
  readonly repoName: ContentRepoName
  /** The clients under test, wired to this fake. */
  readonly repo: ContentRepo
  readonly pageRepo: PageRepo
  readonly headSha: string
  /** GitHub REST paths (with query) requested so far. */
  readonly requests: string[]
  /** Adds (`FakePage`) or removes (`null`) page folders in a new commit on main; returns its SHA. */
  push(message: string, changes: Record<string, FakePage | null>): Promise<string>
  /** The same commit on a branch that starts at main and is not merged. */
  pushToBranch(message: string, changes: Record<string, FakePage | null>): Promise<string>
  /** Adds a folder entry that is not a page (a file, or a folder with an invalid slug) in a new commit. */
  pushOtherEntry(name: string, type: 'file' | 'dir'): Promise<string>
  /** The next request (or the next one matching `on`) answers `status` and a GitHub-style error body. */
  failNext(status: number, options?: FakeFailure): void
  /** Runs before each update of main that arrives from now on, e.g. to push another commit first. */
  beforeRefUpdate(run: (() => Promise<unknown>) | undefined): void
  /** Points main at an earlier commit of this fake (measurement replays prepared commits). */
  moveHead(sha: string): void
  /** Every file at a commit (default: main) as path → text. */
  files(commit?: string): Record<string, string>
  /** SHA of the blob or tree at `path` in a commit (default: main), or null. */
  shaAt(path: string, commit?: string): string | null
  commit(sha: string): { message: string; parents: string[]; committedAt: string }
  /** Handles one GitHub REST request: `Pick<GitHubApp, 'request'>`. */
  request(path: string, init?: RequestInit): Promise<Response>
}

const encoder = new TextEncoder()
const FIRST_COMMIT_AT = Date.parse('2026-12-01T00:00:00Z')

const toHex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))

function concat(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

async function objectSha(type: string, body: Uint8Array): Promise<string> {
  const object = concat([encoder.encode(`${type} ${body.length}\0`), body])
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-1', object)))
}

/** git compares names as if folder names ended with a slash. */
const sortKey = ([name, entry]: [string, Entry]) => (entry.type === 'tree' ? `${name}/` : name)

export interface FakeRepoOptions {
  /** A repo just created on GitHub, without a commit or a branch. */
  empty?: boolean
  /** Anyone can read it. */
  public?: boolean
  /** Time (epoch ms, whole seconds) of the n-th commit; by default they are one minute apart. */
  commitTime?: (index: number) => number
}

export function createFakeContentRepo(
  repoName: ContentRepoName = { owner: 'owner-test', name: 'docs-hub-content' },
  options: FakeRepoOptions = {},
): FakeContentRepo {
  const { commitTime = (index) => FIRST_COMMIT_AT + index * 60_000 } = options
  const blobs = new Map<string, Uint8Array>()
  const trees = new Map<string, Tree>()
  const commits = new Map<string, Commit>()
  const requests: string[] = []
  let head = ''
  let failure: ({ status: number } & FakeFailure) | undefined
  let refUpdateHook: (() => Promise<unknown>) | undefined

  async function addBlob(bytes: Uint8Array): Promise<string> {
    const sha = await objectSha('blob', bytes)
    blobs.set(sha, bytes)
    return sha
  }

  async function addTree(tree: Tree): Promise<string> {
    const entries = [...tree].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1))
    const body = entries.flatMap(([name, entry]) => [
      encoder.encode(`${entry.mode.replace(/^0/, '')} ${name}\0`),
      fromHex(entry.sha),
    ])
    const sha = await objectSha('tree', concat(body))
    trees.set(sha, new Map(entries))
    return sha
  }

  /** A copy of `base` with each change put at its path; folders left empty disappear, as in git. */
  async function changeTree(base: string | undefined, changes: [path: string, entry: Entry | null][]): Promise<string> {
    const tree: Tree = new Map(base === undefined ? [] : trees.get(base))
    const below = new Map<string, [string, Entry | null][]>()
    for (const [path, entry] of changes) {
      const slash = path.indexOf('/')
      const name = slash === -1 ? path : path.slice(0, slash)
      if (slash !== -1) below.set(name, [...(below.get(name) ?? []), [path.slice(slash + 1), entry]])
      else if (entry) tree.set(name, entry)
      else tree.delete(name)
    }
    for (const [name, inner] of below) {
      const old = tree.get(name)
      const sha = await changeTree(old?.type === 'tree' ? old.sha : undefined, inner)
      if (trees.get(sha)?.size === 0) tree.delete(name)
      else tree.set(name, { mode: '040000', type: 'tree', sha })
    }
    return addTree(tree)
  }

  async function addCommit(message: string, tree: string, parents: string[]): Promise<string> {
    const committedAt = new Date(commitTime(commits.size)).toISOString().replace('.000', '')
    const lines = [`tree ${tree}`, ...parents.map((parent) => `parent ${parent}`), `committer ${committedAt}`]
    const sha = await objectSha('commit', encoder.encode(`${lines.join('\n')}\n\n${message}`))
    commits.set(sha, { sha, message, tree, parents, committedAt })
    return sha
  }

  // The store starts with one commit, made on first use: hashing is asynchronous.
  let started: Promise<void> | undefined
  const start = () => {
    started ??= (async () => {
      if (options.empty) return
      const readme = await addBlob(encoder.encode('docs-hub-content\n'))
      const tree = await changeTree(undefined, [['README.md', { mode: '100644', type: 'blob', sha: readme }]])
      head = await addCommit('Initial commit', tree, [])
    })()
    return started
  }

  function entryAt(path: string, commitSha: string): Entry | null {
    const commit = commits.get(commitSha)
    if (!commit) return null
    let entry: Entry = { mode: '040000', type: 'tree', sha: commit.tree }
    for (const name of path.split('/')) {
      const next: Entry | undefined = entry.type === 'tree' ? trees.get(entry.sha)?.get(name) : undefined
      if (!next) return null
      entry = next
    }
    return entry
  }

  function walk(treeSha: string, prefix = ''): { path: string; entry: Entry }[] {
    return [...(trees.get(treeSha) ?? [])].flatMap(([name, entry]) => [
      { path: prefix + name, entry },
      ...(entry.type === 'tree' ? walk(entry.sha, `${prefix}${name}/`) : []),
    ])
  }

  function ancestors(from: string): Set<string> {
    const seen = new Set<string>()
    const queue = [from]
    for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
      if (seen.has(sha)) continue
      seen.add(sha)
      queue.push(...(commits.get(sha)?.parents ?? []))
    }
    return seen
  }

  /** `git log <from> -- <path>`: a commit counts when the path differs from every parent. */
  function log(from: string, path: string): Commit[] {
    const found: Commit[] = []
    const seen = new Set<string>()
    const queue = [from]
    for (let sha = queue.shift(); sha !== undefined; sha = queue.shift()) {
      const commit = commits.get(sha)
      if (!commit || seen.has(sha)) continue
      seen.add(sha)
      const here = entryAt(path, sha)?.sha
      const same = commit.parents.find((parent) => entryAt(path, parent)?.sha === here)
      if (same === undefined && (here !== undefined || commit.parents.length > 0)) found.push(commit)
      queue.push(...(same === undefined ? commit.parents : [same]))
    }
    return found
  }

  async function commitPages(message: string, changes: Record<string, FakePage | null>): Promise<string> {
    await start()
    const entries: [string, Entry | null][] = []
    for (const [slug, page] of Object.entries(changes)) {
      if (page === null) {
        entries.push([`pages/${slug}`, null])
        continue
      }
      const pageJson = page.meta === null || typeof page.meta === 'string' ? page.meta : JSON.stringify(page.meta)
      const files = { 'site/index.html': page.site ?? '', ...page.files }
      const folder: [string, Entry][] = []
      for (const [path, content] of Object.entries(pageJson === null ? files : { ...files, 'page.json': pageJson })) {
        const bytes = typeof content === 'string' ? encoder.encode(content) : content
        folder.push([path, { mode: '100644', type: 'blob', sha: await addBlob(bytes) }])
      }
      entries.push([`pages/${slug}`, { mode: '040000', type: 'tree', sha: await changeTree(undefined, folder) }])
    }
    const parent = commits.get(head)
    return addCommit(message, await changeTree(parent?.tree, entries), [head])
  }

  const url = (path: string) => `https://api.github.test/repos/${repoName.owner}/${repoName.name}${path}`
  const notFound = (c: Context, message = 'Not Found') => c.json({ message }, 404)
  const raw = (bytes: Uint8Array | undefined, headers: Record<string, string>) =>
    new Response(bytes as Uint8Array<ArrayBuffer>, { headers })
  const invalid = (c: Context, message: string) => c.json({ message, errors: [] }, 422)

  const api = new Hono().basePath(`/repos/${repoName.owner}/${repoName.name}`)

  api.use(async (c, next) => {
    await start()
    const { pathname, search } = new URL(c.req.url)
    requests.push(pathname + search)
    if (failure && `${c.req.method} ${pathname}${search}`.includes(failure.on ?? '')) {
      const { status, headers } = failure
      failure = undefined
      return c.json({ message: 'secret detail of the failure' }, status as ContentfulStatusCode, headers)
    }
    if (head === '' && pathname.includes('/git/')) return c.json({ message: 'Git Repository is empty.' }, 409)
    await next()
  })

  api.get('/', (c) => c.json({ name: repoName.name, private: !options.public }))

  api.get('/branches/main', (c) => {
    if (head === '') return notFound(c, 'Branch not found')
    const { message, tree } = commits.get(head) as Commit
    return c.json({ name: 'main', commit: { sha: head, commit: { message, tree: { sha: tree } } } })
  })

  api.get('/contents/*', (c) => {
    const ref = c.req.query('ref') ?? head
    if (!commits.has(ref)) return notFound(c, `No commit found for the ref ${ref}`)
    const path = decodeURIComponent(new URL(c.req.url).pathname.split('/contents/')[1] ?? '')
    const entry = entryAt(path, ref)
    if (!entry) return notFound(c)
    const accept = c.req.header('accept')
    if (entry.type === 'blob') {
      if (accept !== 'application/vnd.github.raw+json') return c.json({ message: 'raw only' }, 415)
      return raw(blobs.get(entry.sha), { 'content-type': 'application/vnd.github.raw+json; charset=utf-8' })
    }
    const entries = [...(trees.get(entry.sha) ?? [])].map(([name, { type, sha }]) => ({
      type: type === 'tree' ? 'dir' : 'file',
      name,
      path: `${path}/${name}`,
      sha,
      size: 0,
    }))
    if (accept !== 'application/vnd.github.object+json') return c.json(entries)
    return c.json({ type: 'dir', name: path.split('/').at(-1), path, sha: entry.sha, size: 0, entries })
  })

  /** Creates a file only: changing one needs the SHA of its blob, which the hub never sends. */
  api.put('/contents/*', async (c) => {
    const { message, content, branch } = await c.req.json<{ message: string; content: string; branch?: string }>()
    if (branch !== undefined && branch !== 'main') return notFound(c, `Branch ${branch} not found`)
    const path = decodeURIComponent(new URL(c.req.url).pathname.split('/contents/')[1] ?? '')
    if (head !== '' && entryAt(path, head)) return invalid(c, 'Invalid request.\n\n"sha" wasn\'t supplied.')
    const blob: Entry = { mode: '100644', type: 'blob', sha: await addBlob(base64Decode(content)) }
    const tree = await changeTree(commits.get(head)?.tree, [[path, blob]])
    head = await addCommit(message, tree, head === '' ? [] : [head])
    return c.json({ content: { path, sha: blob.sha }, commit: { sha: head } }, 201)
  })

  api.post('/git/blobs', async (c) => {
    const body = await c.req.json<{ content?: unknown; encoding?: unknown }>().catch(() => null)
    if (typeof body?.content !== 'string') return invalid(c, 'Invalid request.')
    let bytes: Uint8Array
    try {
      bytes = body.encoding === 'base64' ? base64Decode(body.content) : encoder.encode(body.content)
    } catch {
      return invalid(c, 'content is not valid Base64')
    }
    const sha = await addBlob(bytes)
    return c.json({ sha, url: url(`/git/blobs/${sha}`) }, 201)
  })

  api.get('/git/blobs/:sha', (c) => {
    const bytes = blobs.get(c.req.param('sha'))
    if (!bytes) return notFound(c)
    if (c.req.header('accept') !== 'application/vnd.github.raw+json') return c.json({ message: 'raw only' }, 415)
    // Worse than GitHub's own text/plain, to show that the hub never passes these on.
    return raw(bytes, { 'content-type': 'text/html', 'content-disposition': 'inline', 'set-cookie': 'a=b' })
  })

  api.get('/git/trees/:sha', (c) => {
    const sha = c.req.param('sha')
    if (!trees.has(sha)) return notFound(c)
    const tree = walk(sha)
      .filter(({ path }) => c.req.query('recursive') !== undefined || !path.includes('/'))
      .map(({ path, entry }) => {
        const object = { path, ...entry, url: url(`/git/${entry.type}s/${entry.sha}`) }
        return entry.type === 'blob' ? { ...object, size: blobs.get(entry.sha)?.length ?? 0 } : object
      })
    return c.json({ sha, url: url(`/git/trees/${sha}`), tree, truncated: false })
  })

  api.post('/git/trees', async (c) => {
    const body = await c.req.json<{
      base_tree?: string
      tree: { path: string; mode: Entry['mode']; type: Entry['type']; sha?: string | null; content?: string }[]
    }>()
    if (body.base_tree !== undefined && !trees.has(body.base_tree)) return invalid(c, 'base_tree is not a tree oid')
    const changes: [string, Entry | null][] = []
    for (const { path, mode, type, sha, content } of body.tree) {
      if (path.split('/').some((name) => ['', '.', '..', '.git'].includes(name.toLowerCase()))) {
        return invalid(c, 'tree.path contains a malformed path component')
      }
      if (sha === null) {
        changes.push([path, null])
        continue
      }
      const object = content === undefined ? (sha ?? '') : await addBlob(encoder.encode(content))
      if (!(type === 'tree' ? trees : blobs).has(object)) return invalid(c, `tree.sha ${object} is not a valid ${type}`)
      changes.push([path, { mode, type, sha: object }])
    }
    const sha = await changeTree(body.base_tree, changes)
    const tree = [...(trees.get(sha) ?? [])].map(([path, entry]) => ({ path, ...entry }))
    return c.json({ sha, url: url(`/git/trees/${sha}`), tree, truncated: false }, 201)
  })

  api.post('/git/commits', async (c) => {
    const { message, tree, parents } = await c.req.json<{ message: string; tree: string; parents: string[] }>()
    if (!trees.has(tree) || !parents.every((parent) => commits.has(parent))) return invalid(c, 'Object does not exist')
    const sha = await addCommit(message, tree, parents)
    return c.json({ sha, message, tree: { sha: tree } }, 201)
  })

  api.patch('/git/refs/heads/main', async (c) => {
    const { sha, force } = await c.req.json<{ sha: string; force?: boolean }>()
    await refUpdateHook?.()
    if (!commits.has(sha)) return invalid(c, 'Object does not exist')
    if (!force && !ancestors(sha).has(head)) return invalid(c, 'Update is not a fast forward')
    head = sha
    return c.json({ ref: 'refs/heads/main', object: { type: 'commit', sha } })
  })

  api.get('/commits', (c) => {
    const { sha = 'main', path = '', per_page = '30', page = '1' } = c.req.query()
    const from = sha === 'main' ? head : sha
    if (!commits.has(from)) return notFound(c)
    const all = log(from, path)
    const end = Number(page) * Number(per_page)
    if (end < all.length) {
      c.header('Link', `<${url(`/commits?page=${Number(page) + 1}`)}>; rel="next", <${url('/commits')}>; rel="last"`)
    }
    return c.json(
      all.slice(end - Number(per_page), end).map((commit) => ({
        sha: commit.sha,
        commit: { message: commit.message, committer: { name: 'GitHub', date: commit.committedAt } },
        parents: commit.parents.map((parent) => ({ sha: parent })),
      })),
    )
  })

  api.get('/compare/:basehead', (c) => {
    const [base = '', tip = ''] = c.req.param('basehead').split('...')
    if (!commits.has(base) || !commits.has(tip)) return notFound(c)
    if (base === tip) return c.json({ status: 'identical' })
    if (ancestors(tip).has(base)) return c.json({ status: 'ahead' })
    return c.json({ status: ancestors(base).has(tip) ? 'behind' : 'diverged' })
  })

  const request = async (path: string, init: RequestInit = {}) =>
    api.fetch(new Request(`https://api.github.test${path}`, init))

  return {
    repoName,
    repo: createGitHubContentRepo({ request }, repoName),
    pageRepo: createGitHubPageRepo({ request }, repoName),
    get headSha() {
      return head
    },
    requests,
    async push(message, changes) {
      head = await commitPages(message, changes)
      return head
    },
    pushToBranch: commitPages,
    async pushOtherEntry(name, type) {
      await start()
      const file: Entry = { mode: '100644', type: 'blob', sha: await addBlob(encoder.encode('x')) }
      const path = type === 'file' ? `pages/${name}` : `pages/${name}/page.json`
      head = await addCommit(`add ${name}`, await changeTree(commits.get(head)?.tree, [[path, file]]), [head])
      return head
    },
    failNext(status, options = {}) {
      failure = { status, ...options }
    },
    beforeRefUpdate(run) {
      refUpdateHook = run
    },
    moveHead(sha) {
      if (!commits.has(sha)) throw new Error('unknown commit')
      head = sha
    },
    files(commit = head) {
      const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true })
      const all = walk(commits.get(commit)?.tree ?? '').filter(({ entry }) => entry.type === 'blob')
      return Object.fromEntries(all.map(({ path, entry }) => [path, decoder.decode(blobs.get(entry.sha))]))
    },
    shaAt(path, commit = head) {
      return entryAt(path, commit)?.sha ?? null
    },
    commit(sha) {
      const commit = commits.get(sha)
      if (!commit) throw new Error('unknown commit')
      return commit
    },
    request,
  }
}

/** A valid page.json with invented content; `overrides` replace fields. */
export function pageMeta(title: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title, type: 'runbook', project: 'Dự án A', status: 'active', tags: ['mẫu'], ...overrides }
}
