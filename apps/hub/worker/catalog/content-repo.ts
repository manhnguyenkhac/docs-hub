import { isValidSlug } from '@docs-hub/shared'
import { z } from 'zod'
import { GitHubApiError, GitHubAppConfigError } from '../github/errors.ts'
import type { GitHubApp } from '../github/index.ts'
import { readBytesCapped } from '../lib/read-capped.ts'

// Read access to docs-hub-content (D-07) for the catalog: the tip of `main`, the page folders with their git tree SHA,
// and one page.json. Three small GitHub REST calls plus one per changed page (docs/ARCHITECTURE.md §4.4).

/** Production branch of the content repo (the Pages production branch too, ARCHITECTURE §2). */
export const CONTENT_BRANCH = 'main'
/** The contents API lists at most 1,000 entries of a folder; a full listing would hide pages, so it is refused. */
export const MAX_PAGE_DIRS = 1000
/** page.json is a few hundred bytes; anything far larger is not a page.json worth parsing in a request. */
export const MAX_PAGE_JSON_BYTES = 64 * 1024

export interface ContentCommit {
  sha: string
  message: string
}

export interface PageDir {
  slug: string
  /** Git tree SHA of `pages/<slug>/`: it changes exactly when a file of the page changes. */
  treeSha: string
}

export interface ContentRepo {
  /** The commit at the tip of the content branch. */
  head(): Promise<ContentCommit>
  /** The page folders `pages/<slug>/` at `commitSha` (folders with an invalid slug are left out). */
  listPageDirs(commitSha: string): Promise<PageDir[]>
  /** The text of `pages/<slug>/page.json` at `commitSha`, or null when it is missing or too large. */
  readPageJson(commitSha: string, slug: string): Promise<string | null>
}

/** The content repo answered, but not with something the catalog can trust (e.g. a truncated listing). */
export class ContentRepoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContentRepoError'
  }
}

export interface ContentRepoName {
  owner: string
  name: string
}

const ContentRepoEnvSchema = z.object({
  GITHUB_CONTENT_REPO: z
    .string()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/)
    .refine((value) => !['.', '..'].includes(value.split('/')[1] ?? '')),
})

/** Reads `GITHUB_CONTENT_REPO` (`owner/name`); the error names the variable, never its value. */
export function parseContentRepoEnv(env: unknown): ContentRepoName {
  const parsed = ContentRepoEnvSchema.safeParse(env)
  if (!parsed.success) throw new GitHubAppConfigError('Content repo is not configured: GITHUB_CONTENT_REPO')
  const [owner = '', name = ''] = parsed.data.GITHUB_CONTENT_REPO.split('/')
  return { owner, name }
}

const ShaSchema = z.string().regex(/^[0-9a-f]{40}$/)
const BranchSchema = z.object({
  commit: z.object({ sha: ShaSchema, commit: z.object({ message: z.string() }) }),
})
const ListingSchema = z.array(z.object({ type: z.string(), name: z.string(), sha: ShaSchema }))

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function assertSha(sha: string): void {
  if (!ShaSchema.safeParse(sha).success) throw new TypeError('commit SHA must be 40 lowercase hex characters')
}

export function createGitHubContentRepo(app: Pick<GitHubApp, 'request'>, repo: ContentRepoName): ContentRepo {
  const base = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`

  /** GETs `path` and parses the JSON answer with `schema`; `endpoint` names the call in errors (no data in it). */
  async function getJson<T>(path: string, endpoint: string, schema: z.ZodType<T>): Promise<T> {
    const res = await app.request(path)
    if (res.status !== 200) {
      await res.body?.cancel()
      throw new GitHubApiError(res.status, `GitHub GET ${endpoint} returned ${res.status}`)
    }
    const parsed = schema.safeParse(parseJson(await res.text()))
    if (!parsed.success) throw new GitHubApiError(res.status, `GitHub GET ${endpoint} returned an unexpected body`)
    return parsed.data
  }

  return {
    async head() {
      const branch = await getJson(
        `${base}/branches/${encodeURIComponent(CONTENT_BRANCH)}`,
        '/repos/{owner}/{repo}/branches/{branch}',
        BranchSchema,
      )
      return { sha: branch.commit.sha, message: branch.commit.commit.message }
    },

    async listPageDirs(commitSha) {
      assertSha(commitSha)
      // A missing pages/ folder (404) is an error, never "no pages": treating it as empty would delete the catalog.
      const entries = await getJson(
        `${base}/contents/pages?ref=${commitSha}`,
        '/repos/{owner}/{repo}/contents/pages',
        ListingSchema,
      )
      if (entries.length >= MAX_PAGE_DIRS) throw new ContentRepoError('pages/ listing may be truncated')
      return entries
        .filter((entry) => entry.type === 'dir' && isValidSlug(entry.name))
        .map((entry) => ({ slug: entry.name, treeSha: entry.sha }))
    },

    async readPageJson(commitSha, slug) {
      assertSha(commitSha)
      if (!isValidSlug(slug)) throw new TypeError('invalid page slug')
      const res = await app.request(`${base}/contents/pages/${encodeURIComponent(slug)}/page.json?ref=${commitSha}`, {
        headers: { accept: 'application/vnd.github.raw+json' },
      })
      if (res.status === 404) {
        await res.body?.cancel()
        return null
      }
      if (res.status !== 200) {
        await res.body?.cancel()
        throw new GitHubApiError(res.status, `GitHub GET /repos/{owner}/{repo}/contents/{path} returned ${res.status}`)
      }
      const bytes = await readBytesCapped(res.body, MAX_PAGE_JSON_BYTES)
      // TextDecoder drops a leading UTF-8 BOM, like prepare-site does before parsing page.json.
      return bytes === null ? null : new TextDecoder().decode(bytes)
    },
  }
}
