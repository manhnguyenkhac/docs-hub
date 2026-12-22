import { COMMIT_SHA_PATTERN, type GitTree, GitTreeSchema } from '@docs-hub/shared'
import { z } from 'zod'
import {
  CONTENT_BRANCH,
  type ContentRepo,
  type ContentRepoName,
  createGitHubContentRepo,
} from '../catalog/content-repo.ts'
import { GitHubApiError } from '../github/errors.ts'
import type { GitHubApp } from '../github/index.ts'
import { createRepoClient } from '../github/repo-client.ts'
import { readBytesCapped } from '../lib/read-capped.ts'

// Git operations on docs-hub-content for publishing, versions and restore (T4.2–T4.6), over the GitHub REST API. File
// contents only ever pass through as streams; the listings read here are small except the tree of a whole page.

/** More than PUBLISH_MAX_FILES files at about 300 bytes each; parsing a larger listing costs too much CPU. */
const MAX_LISTING_BYTES = 256 * 1024
/** Page size of the version list. */
export const VERSIONS_PER_PAGE = 30

export interface BranchTip {
  commit: string
  /** Root tree of that commit. */
  tree: string
}

/** The folder `pages/<slug>` at one commit. */
export interface PageFolder {
  tree: string
  /** Tree of `pages/<slug>/site`, null when the folder is missing. */
  siteTree: string | null
}

export type TreeEntry =
  | { path: string; mode: '100644'; type: 'blob'; sha: string }
  | { path: string; mode: '100644'; type: 'blob'; content: string }
  | { path: string; mode: '040000'; type: 'tree'; sha: string }

export interface PageCommit {
  sha: string
  message: string
  /** ISO 8601 committer date. */
  committedAt: string
}

export interface PageRepo extends Pick<ContentRepo, 'readPageJson'> {
  tip(): Promise<BranchTip>
  /** The page's folder at `commit`; null when the commit or the folder does not exist. */
  pageFolder(commit: string, slug: string): Promise<PageFolder | null>
  /** Stores one blob. `body` is GitHub's own request JSON, `length` its exact size in bytes. */
  uploadBlob(body: ReadableStream<Uint8Array>, length: number): Promise<string>
  /** GitHub's answer with the raw bytes of a blob, or null when the repo does not have it. Pass on the body only. */
  readBlob(sha: string): Promise<Response | null>
  /** GitHub's answer with the recursive listing of a tree (GitTreeSchema). Pass on the body only. */
  readTree(tree: string): Promise<Response>
  /** The same listing parsed, or null when it is too large to parse in a request. */
  listTree(tree: string): Promise<GitTree | null>
  /** Makes a tree: exactly `entries`, or the tree `base` with `entries` put over it. */
  createTree(entries: TreeEntry[], base?: string): Promise<string>
  createCommit(message: string, tree: string, parent: string): Promise<string>
  /** Moves `main` to `commit`; false when GitHub refuses because it is not a fast-forward. */
  moveMain(commit: string): Promise<boolean>
  /** The commits that changed the page, newest first. */
  pageCommits(slug: string, page: number): Promise<{ commits: PageCommit[]; hasMore: boolean }>
  /** The last commit that changed the page, at or before `commit`. */
  lastPageCommit(slug: string, commit: string): Promise<string | null>
  /** True when `commit` is `tip` or one of its ancestors. */
  isAncestor(commit: string, tip: string): Promise<boolean>
}

const GET_TREE = 'GET /git/trees/{tree_sha}'

const Sha = z.string().regex(COMMIT_SHA_PATTERN)
const ObjectSchema = z.object({ sha: Sha })
const TipSchema = z.object({ commit: z.object({ sha: Sha, commit: z.object({ tree: ObjectSchema }) }) })
const FolderSchema = z.object({
  type: z.literal('dir'),
  sha: Sha,
  entries: z.array(z.object({ name: z.string(), type: z.string(), sha: Sha })),
})
const CommitsSchema = z.array(
  z.object({
    sha: Sha,
    commit: z.object({ message: z.string(), committer: z.object({ date: z.iso.datetime({ offset: true }) }) }),
  }),
)
const CompareSchema = z.object({ status: z.string() })

export function createGitHubPageRepo(app: Pick<GitHubApp, 'request'>, name: ContentRepoName): PageRepo {
  const github = createRepoClient(app, name)

  /** Commits of `pages/<slug>` reachable from `from` (GitHub's `git log <from> -- pages/<slug>`). */
  const log = (slug: string, from: string, perPage: number, page = 1) =>
    github.call('GET /commits', `/commits?sha=${from}&path=pages/${slug}&per_page=${perPage}&page=${page}`)

  const readTree = (tree: string) => github.call(GET_TREE, `/git/trees/${tree}?recursive=1`)

  return {
    readPageJson: createGitHubContentRepo(app, name).readPageJson,

    async tip() {
      const { commit } = await github.json('GET /branches/{branch}', `/branches/${CONTENT_BRANCH}`, TipSchema)
      return { commit: commit.sha, tree: commit.commit.tree.sha }
    },

    async pageFolder(commit, slug) {
      const endpoint = 'GET /contents/{path}'
      // The object media type gives the folder's own tree SHA with its entries in one call.
      const accept = 'application/vnd.github.object+json'
      const res = await github.find(endpoint, `/contents/pages/${slug}?ref=${commit}`, { accept })
      if (!res) return null
      const folder = await github.parse(endpoint, res, FolderSchema)
      const site = folder.entries.find((entry) => entry.name === 'site' && entry.type === 'dir')
      return { tree: folder.sha, siteTree: site?.sha ?? null }
    },

    async uploadBlob(body, length) {
      // Keeps Content-Length on the request to GitHub and refuses a body that is longer or shorter than declared,
      // natively: no JavaScript runs per chunk. A broken pipe also breaks the call below, which reports it.
      const fixed = new FixedLengthStream(length)
      body.pipeTo(fixed.writable).catch(() => {})
      const { sha } = await github.json('POST /git/blobs', '/git/blobs', ObjectSchema, { body: fixed.readable })
      return sha
    },

    readBlob: (sha) =>
      github.find('GET /git/blobs/{file_sha}', `/git/blobs/${sha}`, { accept: 'application/vnd.github.raw+json' }),

    readTree,

    async listTree(tree) {
      const bytes = await readBytesCapped((await readTree(tree)).body, MAX_LISTING_BYTES)
      if (bytes === null) return null
      const listing = await github.parse(GET_TREE, new Response(bytes), GitTreeSchema)
      return listing.truncated ? null : listing
    },

    async createTree(entries, base) {
      const body = { tree: entries, ...(base === undefined ? {} : { base_tree: base }) }
      const res = await github.call('POST /git/trees', '/git/trees', { body })
      // The answer lists the new tree, hundreds of kB for a large page. Its id comes first, so the rest is parsed only
      // if that ever changes.
      const text = await res.text()
      const sha = /^\{"sha":"([0-9a-f]{40})"/.exec(text)?.[1]
      return sha ?? (await github.parse('POST /git/trees', new Response(text), ObjectSchema)).sha
    },

    async createCommit(message, tree, parent) {
      const body = { message, tree, parents: [parent] }
      return (await github.json('POST /git/commits', '/git/commits', ObjectSchema, { body })).sha
    },

    async moveMain(commit) {
      const res = await github.call('PATCH /git/refs/{ref}', `/git/refs/heads/${CONTENT_BRANCH}`, {
        body: { sha: commit, force: false },
        allow: [409, 422],
      })
      await res.body?.cancel()
      return res.ok
    },

    async pageCommits(slug, page) {
      const res = await log(slug, CONTENT_BRANCH, VERSIONS_PER_PAGE, page)
      const commits = await github.parse('GET /commits', res, CommitsSchema)
      return {
        commits: commits.map(({ sha, commit }) => ({
          sha,
          message: commit.message,
          committedAt: new Date(commit.committer.date).toISOString(),
        })),
        hasMore: /;\s*rel="next"/.test(res.headers.get('link') ?? ''),
      }
    },

    async lastPageCommit(slug, commit) {
      const [last] = await github.parse('GET /commits', await log(slug, commit, 1), CommitsSchema)
      return last?.sha ?? null
    },

    async isAncestor(commit, tip) {
      const endpoint = 'GET /compare/{basehead}'
      // The list of changed files comes only with the first page, so asking for the second keeps the answer small.
      const res = await github.find(endpoint, `/compare/${commit}...${tip}?per_page=1&page=2`)
      if (!res) return false
      const { status } = await github.parse(endpoint, res, CompareSchema)
      return status === 'ahead' || status === 'identical'
    },
  }
}

/** True when GitHub refused the content of a request (422), e.g. a tree with a blob it does not have. */
export const isRefused = (error: unknown) => error instanceof GitHubApiError && error.status === 422
