import { describe, expect, it } from 'vitest'
import { GitHubApiError, GitHubAppConfigError } from '../github/errors.ts'
import { createFakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import {
  ContentRepoError,
  createGitHubContentRepo,
  MAX_PAGE_DIRS,
  MAX_PAGE_JSON_BYTES,
  parseContentRepoEnv,
} from './content-repo.ts'

const NAME = { owner: 'owner-test', name: 'docs-hub-content' }
const SHA = 'a'.repeat(40)

/** A GitHub `request` that answers every call with `response` and records what was asked. */
function stubGitHub(response: () => Response) {
  const calls: { path: string; accept: string | null }[] = []
  const request = async (path: string, init: RequestInit = {}) => {
    calls.push({ path, accept: new Headers(init.headers).get('accept') })
    return response()
  }
  return { calls, repo: createGitHubContentRepo({ request }, NAME) }
}

describe('parseContentRepoEnv', () => {
  it('reads owner/name', () => {
    expect(parseContentRepoEnv({ GITHUB_CONTENT_REPO: 'owner-test/docs-hub-content' })).toEqual(NAME)
  })

  it.each([undefined, '', 'docs-hub-content', 'a/b/c', 'owner/..', '-owner/repo', 'owner/re po', 'https://x/y'])(
    'refuses %j and names only the variable',
    (value) => {
      const run = () => parseContentRepoEnv({ GITHUB_CONTENT_REPO: value })
      expect(run).toThrow(GitHubAppConfigError)
      expect(run).toThrow('Content repo is not configured: GITHUB_CONTENT_REPO')
    },
  )
})

describe('createGitHubContentRepo', () => {
  it('reads the tip of main with its message', async () => {
    const content = createFakeContentRepo()
    const sha = await content.push('Thêm trang mới', { 'cai-dat': { meta: pageMeta('Cài đặt') } })

    expect(await content.repo.head()).toEqual({ sha, message: 'Thêm trang mới' })
    expect(content.requests).toEqual(['/repos/owner-test/docs-hub-content/branches/main'])
  })

  it('lists the page folders with their tree SHA at a commit', async () => {
    const content = createFakeContentRepo()
    const first = await content.push('Một', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const second = await content.push('Hai', { 'so-tay': { meta: pageMeta('Sổ tay') } })

    const atFirst = await content.repo.listPageDirs(first)
    const atSecond = await content.repo.listPageDirs(second)

    expect(atFirst.map((dir) => dir.slug)).toEqual(['cai-dat'])
    expect(atSecond.map((dir) => dir.slug).sort()).toEqual(['cai-dat', 'so-tay'])
    expect(atSecond.find((dir) => dir.slug === 'cai-dat')?.treeSha).toBe(atFirst[0]?.treeSha)
    expect(content.requests.at(-1)).toBe(`/repos/owner-test/docs-hub-content/contents/pages?ref=${second}`)
  })

  it('leaves out files, symlinks and folders that are not valid slugs', async () => {
    const entry = (type: string, name: string) => ({ type, name, sha: SHA })
    const { repo } = stubGitHub(() =>
      Response.json([
        entry('dir', 'cai-dat'),
        entry('file', 'README.md'),
        entry('symlink', 'lien-ket'),
        entry('submodule', 'mo-dun'),
        entry('dir', 'Hoa-Thuong'),
        entry('dir', 'www'),
      ]),
    )
    expect(await repo.listPageDirs(SHA)).toEqual([{ slug: 'cai-dat', treeSha: SHA }])
  })

  it('refuses a listing that may be truncated', async () => {
    const entries = Array.from({ length: MAX_PAGE_DIRS }, (_, index) => ({ type: 'dir', name: `p${index}`, sha: SHA }))
    const { repo } = stubGitHub(() => Response.json(entries))
    await expect(repo.listPageDirs(SHA)).rejects.toBeInstanceOf(ContentRepoError)
  })

  it.each([
    ['a 404 (no pages/ folder)', () => Response.json({ message: 'Not Found' }, { status: 404 })],
    ['a redirect', () => new Response(null, { status: 301, headers: { location: 'https://api.github.test/x' } })],
    ['a file instead of a folder', () => Response.json({ type: 'file', name: 'pages', sha: SHA })],
    ['a tree SHA that is not hex', () => Response.json([{ type: 'dir', name: 'cai-dat', sha: 'nope' }])],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
  ])('fails on %s without quoting data in the error', async (_case, response) => {
    const { repo } = stubGitHub(response)
    const error = await repo.listPageDirs(SHA).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(GitHubApiError)
    expect(String((error as Error).message)).toMatch(/^GitHub GET \/repos\/\{owner\}\/\{repo\}\/contents\/pages /)
  })

  it('reads page.json raw and drops a UTF-8 BOM', async () => {
    const { calls, repo } = stubGitHub(() => new Response('﻿{"title":"Cài đặt"}'))
    expect(await repo.readPageJson(SHA, 'cai-dat')).toBe('{"title":"Cài đặt"}')
    expect(calls).toEqual([
      {
        path: `/repos/owner-test/docs-hub-content/contents/pages/cai-dat/page.json?ref=${SHA}`,
        accept: 'application/vnd.github.raw+json',
      },
    ])
  })

  it('answers null for a missing or oversized page.json', async () => {
    const missing = stubGitHub(() => Response.json({ message: 'Not Found' }, { status: 404 }))
    expect(await missing.repo.readPageJson(SHA, 'cai-dat')).toBeNull()
    const huge = stubGitHub(() => new Response('x'.repeat(MAX_PAGE_JSON_BYTES + 1)))
    expect(await huge.repo.readPageJson(SHA, 'cai-dat')).toBeNull()
    const exact = stubGitHub(() => new Response('x'.repeat(MAX_PAGE_JSON_BYTES)))
    expect(await exact.repo.readPageJson(SHA, 'cai-dat')).toHaveLength(MAX_PAGE_JSON_BYTES)
  })

  it('fails on other statuses', async () => {
    const { repo } = stubGitHub(() => Response.json({ message: 'Server Error' }, { status: 500 }))
    await expect(repo.readPageJson(SHA, 'cai-dat')).rejects.toMatchObject({ name: 'GitHubApiError', status: 500 })
  })

  it.each([
    ['a commit that is not a SHA', 'main', 'cai-dat'],
    ['an upper-case SHA', 'A'.repeat(40), 'cai-dat'],
    ['an invalid slug', SHA, '../secrets'],
  ])('refuses %s before calling GitHub', async (_case, sha, slug) => {
    const { calls, repo } = stubGitHub(() => new Response('{}'))
    await expect(repo.readPageJson(sha, slug)).rejects.toBeInstanceOf(TypeError)
    if (slug === 'cai-dat') await expect(repo.listPageDirs(sha)).rejects.toBeInstanceOf(TypeError)
    expect(calls).toEqual([])
  })
})
