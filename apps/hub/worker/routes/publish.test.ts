import { env, exports } from 'cloudflare:workers'
import { createDb, eq, pageAccess, pages, pageVersions, shareLinks } from '@docs-hub/db'
import {
  gitBlobSha,
  type HubFetch,
  PageMetaSchema,
  PUBLISH_MAX_BLOB_BODY_BYTES,
  PUBLISH_MAX_FILES,
  type PublishFile,
  publishPage,
  toBase64,
  type VersionsResponse,
} from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseContentRepoEnv } from '../catalog/content-repo.ts'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { defaultContentDeps } from '../content/deps.ts'
import { createGitHubPageRepo } from '../content/page-repo.ts'
import { createGitHubApp } from '../github/app.ts'
import { GitHubApiError } from '../github/errors.ts'
import { createMemoryKvCache } from '../lib/kv-cache.ts'
import { TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { type ContentApp, clearContentTables, createContentApp, errorOf } from '../test/content-app.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { createFakeGitHubApi, generateTestAppKey } from '../test/fake-github-api.ts'
import { issueToken } from '../test/hub-client.ts'

const db = createDb(env.DB)
const META = pageMeta('Cài đặt máy chủ')
const UNKNOWN_SHA = 'a'.repeat(40)
let content: FakeContentRepo
let app: ContentApp

beforeEach(async () => {
  await clearContentTables()
  content = createFakeContentRepo()
  app = await createContentApp(content)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const silenceErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {})
const bytesOf = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>
const pageRow = async (slug: string) => (await db.select().from(pages).where(eq(pages.slug, slug)))[0]
const versionsOf = (slug: string) => db.select().from(pageVersions).where(eq(pageVersions.slug, slug))
const blobBody = (text: string) => JSON.stringify({ content: toBase64(bytesOf(text)), encoding: 'base64' })

function postBlob(body: BodyInit | null, headers: Record<string, string> = {}): Promise<Response> {
  return app.hub('/api/publish/blobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  })
}

/** Uploads the files and returns the `files` of the commit request. */
async function upload(files: Record<string, string>) {
  return Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const response = await postBlob(blobBody(text))
      expect(response.status).toBe(200)
      const { sha } = (await response.json()) as { sha: string }
      return { path, sha, size: bytesOf(text).length }
    }),
  )
}

async function commitBody(files: Record<string, string>, overrides: Record<string, unknown> = {}) {
  return { slug: 'cai-dat', meta: META, files: await upload(files), baseTree: null, ...overrides }
}

const postCommit = (body: unknown) => app.send('POST', '/api/publish/commit', body)

async function committed(response: Response): Promise<string> {
  expect(response.status).toBe(200)
  const { commit } = (await response.json()) as { commit: string }
  expect(commit).toMatch(/^[0-9a-f]{40}$/)
  return commit
}

describe('POST /api/publish/blobs', () => {
  it('stores the bytes and answers their git SHA', async () => {
    const response = await postBlob(blobBody('<h1>Cài đặt</h1>'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ sha: await gitBlobSha(bytesOf('<h1>Cài đặt</h1>')) })
  })

  it.each([
    ['another content type', { 'Content-Type': 'text/plain' }, 415, 'unsupported_media_type'],
    ['a content type that only starts alike', { 'Content-Type': 'application/jsonp' }, 415, 'unsupported_media_type'],
    ['an empty Content-Length', { 'Content-Length': '' }, 411, 'length_required'],
    ['a body over the limit', { 'Content-Length': `${PUBLISH_MAX_BLOB_BODY_BYTES + 1}` }, 413, 'payload_too_large'],
  ])('refuses %s without calling GitHub', async (_case, headers, status, code) => {
    const response = await postBlob(blobBody('x'), headers as Record<string, string>)
    expect(await errorOf(response)).toEqual({ status, code })
    expect(content.requests).toEqual([])
  })

  it.each([
    ['longer', -1],
    ['shorter', 1],
  ])('stores nothing from a body %s than its Content-Length', async (_case, difference) => {
    silenceErrors()
    const body = blobBody('dữ liệu')
    const response = await postBlob(body, { 'Content-Length': String(body.length + difference) })
    expect(await errorOf(response)).toEqual({ status: 502, code: 'github_error' })
    const stored = await app.hub(`/api/blobs/${await gitBlobSha(bytesOf('dữ liệu'))}`)
    expect(stored.status).toBe(404)
  })

  it('answers 502 for a stream cut by a revoked token, and the next try works with a new token', async () => {
    silenceErrors()
    const key = await generateTestAppKey()
    const github = createFakeGitHubApi({ appId: '1', installationId: '2', publicKey: key.publicKey, now: Date.now })
    const gitHubApp = createGitHubApp({
      appId: '1',
      installationId: '2',
      privateKeyPem: key.privateKeyPem,
      cache: createMemoryKvCache(),
      fetch: github.fetch,
    })
    const pageRepo = createGitHubPageRepo(gitHubApp, parseContentRepoEnv(env))
    app = await createContentApp(content, { pageRepo: () => pageRepo, now: Date.now })
    expect((await postBlob(blobBody('một'))).status).toBe(200)
    github.revokeAllTokens()

    expect(await errorOf(await postBlob(blobBody('hai')))).toEqual({ status: 502, code: 'github_error' })
    expect((await postBlob(blobBody('hai'))).status).toBe(200)
    expect(github.mintCount).toBe(2)
  })

  it.each([
    [500, {}, 502, 'github_error', null],
    [404, {}, 502, 'github_error', null],
    [403, {}, 502, 'github_error', null],
    [403, { 'retry-after': '30' }, 429, 'github_busy', '30'],
    [403, { 'x-ratelimit-remaining': '0' }, 429, 'github_busy', '60'],
    [429, {}, 429, 'github_busy', '60'],
  ])("answers GitHub's %i %j with %i %s and none of its text", async (status, headers, expected, code, retryAfter) => {
    const error = silenceErrors()
    content.failNext(status, { headers: { ...headers, 'x-github-request-id': 'secret-id' } as Record<string, string> })

    const response = await postBlob(blobBody('x'))

    expect(response.headers.get('retry-after')).toBe(retryAfter)
    expect(response.headers.has('x-github-request-id')).toBe(false)
    const text = await response.text()
    expect(text).not.toContain('secret')
    expect({ status: response.status, code: JSON.parse(text).error.code }).toEqual({ status: expected, code })
    expect(error).toHaveBeenCalledWith(
      `POST /api/publish/blobs failed: GitHub POST /repos/{owner}/{repo}/git/blobs returned ${status}`,
    )
  })
})

describe('POST /api/publish/commit', () => {
  it('creates a page in one commit and shows it in the catalog at once', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    const before = content.headSha
    const files = content.files()

    const meta = { ...META, customer: 'Khách hàng B', summary: '', verifiedAt: '2026-11-30' }
    const body = await commitBody({ 'index.html': '<h1>Một</h1>', 'css/site.css': 'a{}' }, { meta, note: ' Bản đầu ' })
    const commit = await committed(await postCommit(body))

    expect(content.headSha).toBe(commit)
    expect(content.commit(commit)).toMatchObject({
      message: 'publish(cai-dat): Bản đầu\n\nDocs-Hub-Source: hub\n',
      parents: [before],
    })
    const pageJson = {
      $schema: '../../schema/page.schema.json',
      title: 'Cài đặt máy chủ',
      type: 'runbook',
      project: 'Dự án A',
      customer: 'Khách hàng B',
      status: 'active',
      tags: ['mẫu'],
      verifiedAt: '2026-11-30',
      spa: false,
      sync: false,
    }
    expect(content.files()).toEqual({
      ...files,
      'pages/cai-dat/page.json': `${JSON.stringify(pageJson, null, 2)}\n`,
      'pages/cai-dat/site/index.html': '<h1>Một</h1>',
      'pages/cai-dat/site/css/site.css': 'a{}',
    })
    const [version] = await versionsOf('cai-dat')
    expect(version).toMatchObject({
      commitSha: commit,
      treeSha: content.shaAt('pages/cai-dat'),
      source: 'hub',
      deployStatus: 'pending',
    })
    expect(await pageRow('cai-dat')).toMatchObject({
      title: 'Cài đặt máy chủ',
      customer: 'Khách hàng B',
      currentVersionId: version?.id,
    })
    // A new page has no access left over from an earlier one, so nothing is reset.
    expect(await db.select().from(pageAccess)).toEqual([])
  })

  it('replaces site/ as a whole and leaves every other file alone', async () => {
    await content.push('Trang', {
      'cai-dat': {
        meta: META,
        site: 'bản cũ',
        files: { 'site/cu.js': 'cũ', 'site/anh/a.svg': 'cũ', 'snapshot.json': '{}', 'vercel/vercel.json': '{}' },
      },
      'cai-dat-2': { meta: pageMeta('Trang gần tên'), files: { 'site/cu.js': 'giữ' } },
    })
    const before = content.files()
    const baseTree = content.shaAt('pages/cai-dat')

    await committed(await postCommit(await commitBody({ 'index.html': 'bản mới', 'moi.js': 'mới' }, { baseTree })))

    const {
      'pages/cai-dat/site/cu.js': _js,
      'pages/cai-dat/site/anh/a.svg': _svg,
      'pages/cai-dat/page.json': _json,
      ...kept
    } = before
    const { 'pages/cai-dat/page.json': pageJson, ...after } = content.files()
    expect(after).toEqual({
      ...kept,
      'pages/cai-dat/site/index.html': 'bản mới',
      'pages/cai-dat/site/moi.js': 'mới',
    })
    expect(JSON.parse(pageJson ?? '')).toMatchObject({ title: 'Cài đặt máy chủ' })
  })

  it('publishes 60 files through the client with every Worker request far below 50 subrequests', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    const texts = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i ? `tep/${i}.txt` : 'index.html', `#${i}`]))
    const files = Object.entries(texts).map(
      ([path, text]): PublishFile => ({ path, size: text.length, read: async () => bytesOf(text) }),
    )
    const calls: number[] = []
    const oneAtATime: HubFetch = async (path, init) => {
      const before = content.requests.length
      const response = await app.client(path, init)
      calls.push(content.requests.length - before)
      return response
    }
    let queue: Promise<unknown> = Promise.resolve()
    const hub: HubFetch = (path, init) => {
      const next = queue.then(() => oneAtATime(path, init))
      queue = next.catch(() => {})
      return next
    }

    const meta = PageMetaSchema.parse(META)
    const commit = await publishPage({ hub, slug: 'cai-dat', meta, files, base: null })

    expect(calls).toHaveLength(61)
    // One call per upload; the commit needs branch, folder, two trees, commit, ref and the new folder's tree.
    expect(calls.slice(0, 60)).toEqual(Array(60).fill(1))
    expect(calls[60]).toBe(7)
    const site = Object.entries(content.files(commit)).filter(([path]) => path.startsWith('pages/cai-dat/site/'))
    expect(Object.fromEntries(site)).toEqual(
      Object.fromEntries(Object.entries(texts).map(([path, text]) => [`pages/cai-dat/site/${path}`, text])),
    )
  })

  it('commits on top of a push to another page that arrived meanwhile', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    const baseTree = content.shaAt('pages/cai-dat')
    const body = await commitBody({ 'index.html': 'mới' }, { baseTree })
    let pushed = ''
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      pushed = await content.push('Sửa sổ tay', { 'so-tay': { meta: pageMeta('Sổ tay'), site: 'sổ tay mới' } })
    })
    content.requests.length = 0

    const commit = await committed(await postCommit(body))

    expect(content.commit(commit).parents).toEqual([pushed])
    expect(content.files()).toMatchObject({
      'pages/so-tay/site/index.html': 'sổ tay mới',
      'pages/cai-dat/site/index.html': 'mới',
    })
    // The second round makes a new root tree only.
    expect(content.requests.filter((path) => path.endsWith('/git/trees'))).toHaveLength(3)
  })

  it.each([
    ['page_changed', 409, { 'cai-dat': { meta: META, site: 'sửa từ máy tính' } }],
    ['page_not_found', 404, { 'cai-dat': null }],
  ])('checks the page again on the new HEAD: %s', async (code, status, change) => {
    await content.push('Trang', { 'cai-dat': { meta: META }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    const body = await commitBody({ 'index.html': 'mới' }, { baseTree: content.shaAt('pages/cai-dat') })
    content.beforeRefUpdate(() => content.push('Đẩy chen ngang', change))

    expect(await errorOf(await postCommit(body))).toEqual({ status, code })
    expect(content.commit(content.headSha).message).toBe('Đẩy chen ngang')
  })

  it('does not take a slug that became used meanwhile', async () => {
    const body = await commitBody({ 'index.html': 'mới' })
    content.beforeRefUpdate(() => content.push('Trang trùng slug', { 'cai-dat': { meta: META, site: 'của máy tính' } }))

    expect(await errorOf(await postCommit(body))).toEqual({ status: 409, code: 'slug_taken' })
    expect(content.files()['pages/cai-dat/site/index.html']).toBe('của máy tính')
  })

  it('gives up after three rounds while main keeps moving, within the subrequest limit', async () => {
    const body = await commitBody({ 'index.html': 'mới' })
    let pushes = 0
    content.beforeRefUpdate(() => content.push(`Đẩy ${++pushes}`, { 'so-tay': { meta: META, site: `${pushes}` } }))
    content.requests.length = 0

    expect(await errorOf(await postCommit(body))).toEqual({ status: 409, code: 'head_moved' })
    expect(pushes).toBe(3)
    expect(content.requests.length).toBeLessThan(20)
    expect(content.shaAt('pages/cai-dat')).toBeNull()
    expect(await pageRow('cai-dat')).toBeUndefined()
  })

  it('says that nothing was written when the repo refuses the update, not that main is moving', async () => {
    const error = silenceErrors()
    const body = await commitBody({ 'index.html': 'mới' })
    const head = content.headSha
    vi.spyOn(content.pageRepo, 'moveMain').mockResolvedValue(false)

    expect(await errorOf(await postCommit(body))).toEqual({ status: 409, code: 'commit_refused' })
    expect(content.headSha).toBe(head)
    expect(error).toHaveBeenCalledWith('GitHub refused to move main of the content repo: 422')
  })

  it('tells a clear no of GitHub apart from an answer that leaves the result open', async () => {
    silenceErrors()
    const body = await commitBody({ 'index.html': 'mới' })
    content.failNext(403, { on: 'PATCH' })
    expect(await errorOf(await postCommit(body))).toEqual({ status: 409, code: 'commit_refused' })

    content.failNext(403, { on: 'PATCH', headers: { 'retry-after': '60' } })
    expect(await errorOf(await postCommit(body))).toEqual({ status: 429, code: 'github_busy' })
  })

  it('finds its own commit on main when the answer to the update was lost', async () => {
    const body = await commitBody({ 'index.html': 'mới' })
    const moveMain = content.pageRepo.moveMain
    vi.spyOn(content.pageRepo, 'moveMain').mockImplementation(async (commit) => {
      await moveMain(commit)
      throw new GitHubApiError(0, 'answer lost')
    })

    const res = await postCommit(body)

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ commit: content.headSha })
    expect(await pageRow('cai-dat')).toBeDefined()
  })

  it('reports the error when the update never arrived', async () => {
    silenceErrors()
    const body = await commitBody({ 'index.html': 'mới' })
    const head = content.headSha
    content.failNext(503, { on: 'PATCH' })

    expect(await errorOf(await postCommit(body))).toEqual({ status: 502, code: 'github_error' })
    expect(content.headSha).toBe(head)
  })

  it.each([
    ['slug_taken', 409, 'cai-dat', () => null],
    ['page_not_found', 404, 'chua-co', () => UNKNOWN_SHA],
    ['page_changed', 409, 'cai-dat', () => UNKNOWN_SHA],
    // A page whose tree was read before the last edit.
    ['page_changed', 409, 'cai-dat', (old: string | null) => old],
  ])('refuses with %s', async (code, status, slug, baseTree) => {
    await content.push('Trang', { 'cai-dat': { meta: META } })
    const old = content.shaAt('pages/cai-dat')
    const head = await content.push('Sửa', { 'cai-dat': { meta: META, site: 'đã sửa' } })
    const body = await commitBody({ 'index.html': 'mới' }, { slug, baseTree: baseTree(old) })

    expect(await errorOf(await postCommit(body))).toEqual({ status, code })
    expect(content.headSha).toBe(head)
  })

  it('refuses a file that was never uploaded', async () => {
    const body = await commitBody({ 'index.html': 'mới' })
    const files = [...body.files, { path: 'thieu.js', sha: UNKNOWN_SHA, size: 1 }]
    const head = content.headSha
    expect(await errorOf(await postCommit({ ...body, files }))).toEqual({ status: 422, code: 'unknown_blob' })
    expect(content.headSha).toBe(head)
  })

  it.each([
    ['../page.json', 'unsafe_path'],
    ['../../so-tay/site/index.html', 'unsafe_path'],
    ['a/../../page.json', 'unsafe_path'],
    ['./page.json', 'unsafe_path'],
    ['/pages/so-tay/page.json', 'unsafe_path'],
    ['..\\page.json', 'unsafe_path'],
    ['a/.git/config', 'unsafe_path'],
    ['__hub/page.json', 'reserved_name'],
    ['_worker.js', 'reserved_name'],
    ['.env', 'secret_file'],
  ])('refuses the path %s before calling GitHub', async (path, code) => {
    const body = await commitBody({ 'index.html': 'mới' })
    const files = [...body.files, { ...body.files[0], path }]
    content.requests.length = 0
    expect(await errorOf(await postCommit({ ...body, files }))).toEqual({
      status: 400,
      code: 'invalid_site',
      problems: [{ code, path }],
    })
    expect(content.requests).toEqual([])
  })

  it.each([
    ['a slug with a path', { slug: '../so-tay' }],
    ['a reserved slug', { slug: 'main' }],
    ['an unknown field', { visibility: 'public' }],
    ['a page.json with an unknown field', { meta: { ...META, visibility: 'public' } }],
    ['no files', { files: [] }],
    ['a short SHA', { files: [{ path: 'index.html', sha: 'abc', size: 1 }] }],
    ['an extra field in a file', { files: [{ path: 'index.html', sha: UNKNOWN_SHA, size: 1, mode: '120000' }] }],
    ['no baseTree', { baseTree: undefined }],
    ['a note over 200 characters', { note: 'x'.repeat(201) }],
    [
      'too many files',
      {
        files: Array.from({ length: PUBLISH_MAX_FILES + 1 }, (_, i) => ({ path: `${i}`, sha: UNKNOWN_SHA, size: 1 })),
      },
    ],
  ])('refuses %s', async (_case, overrides) => {
    const body = {
      slug: 'cai-dat',
      meta: META,
      files: [{ path: 'index.html', sha: UNKNOWN_SHA, size: 1 }],
      baseTree: null,
      ...overrides,
    }
    expect(await errorOf(await postCommit(body))).toEqual({ status: 400, code: 'bad_request' })
    expect(content.requests).toEqual([])
  })

  it('refuses a body that is not JSON or far too large, with the code of the contract', async () => {
    const post = (body: string) => app.hub('/api/publish/commit', { method: 'POST', body })
    expect(await errorOf(await post('{"slug":'))).toEqual({ status: 400, code: 'bad_request' })
    expect(await errorOf(await post(`"${'x'.repeat(600 * 1024)}"`))).toEqual({ status: 400, code: 'bad_request' })
  })

  it('makes no commit when nothing changed and answers the version that has this content', async () => {
    const body = await commitBody({ 'index.html': 'một' })
    const first = await committed(await postCommit(body))
    const head = await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })

    const again = await committed(await postCommit({ ...body, baseTree: content.shaAt('pages/cai-dat') }))

    expect(again).toBe(first)
    expect(content.headSha).toBe(head)
  })

  it('keeps one version with source hub when the webhook or the cron comes after it', async () => {
    const commit = await committed(await postCommit(await commitBody({ 'index.html': 'một' })))
    const [version] = await versionsOf('cai-dat')

    const result = await reconcileCatalog({ db, repo: content.repo })

    expect(result).toMatchObject({ commit, updated: [], reassigned: [] })
    expect(await versionsOf('cai-dat')).toEqual([version])
    expect(await reconcileCatalog({ db, repo: content.repo })).toMatchObject({ upToDate: true })
  })

  it('answers the commit even when the catalog cannot be written, and the webhook records it as hub', async () => {
    const error = silenceErrors()
    const body = await commitBody({ 'index.html': 'một' })
    const folder = content.pageRepo.pageFolder
    vi.spyOn(content.pageRepo, 'pageFolder').mockImplementationOnce(folder).mockRejectedValueOnce(new Error('boom'))

    const commit = await committed(await postCommit(body))

    expect(content.headSha).toBe(commit)
    expect(await pageRow('cai-dat')).toBeUndefined()
    expect(error).toHaveBeenCalledWith(`Catalog: cai-dat at ${commit.slice(0, 7)} was not recorded: Error`)
    await reconcileCatalog({ db, repo: content.repo })
    expect(await versionsOf('cai-dat')).toMatchObject([{ commitSha: commit, source: 'hub', deployStatus: 'pending' }])
  })

  describe('a version built by an app repository (T6.5)', () => {
    const APP_COMMIT = '1a2b3c4d'.repeat(5)
    let token: string
    const postAs = (body: unknown) =>
      app.hub('/api/publish/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
    const sourceOf = async (commit: string) => {
      const list = await app.hub('/api/pages/cai-dat/versions')
      const { versions } = (await list.json()) as VersionsResponse
      return versions.find((version) => version.commit === commit)
    }
    beforeEach(async () => {
      token = await issueToken(db, ['pages:write'])
      await content.push('Trang', { 'cai-dat': { meta: META } })
    })
    const build = async (overrides: Record<string, unknown> = {}) =>
      commitBody(
        { 'index.html': 'bản build' },
        { baseTree: content.shaAt('pages/cai-dat'), appCommit: APP_COMMIT, ...overrides },
      )

    it('is listed as app-build, with the commit of the app in its note', async () => {
      const commit = await committed(await postAs(await build()))

      expect(content.commit(commit).message).toBe(
        `publish(cai-dat): Build từ commit 1a2b3c4\n\nDocs-Hub-Source: app-build\nApp-Commit: ${APP_COMMIT}\n`,
      )
      expect(await versionsOf('cai-dat')).toMatchObject([{ commitSha: commit, source: 'app-build' }])
      expect(await sourceOf(commit)).toMatchObject({
        source: 'app-build',
        message: 'publish(cai-dat): Build từ commit 1a2b3c4',
      })
    })

    it.each([
      ['Docs-Hub-Source: hub', 'app-build', { appCommit: APP_COMMIT }],
      ['Vercel-Deployment: dpl_1', 'app-build', { appCommit: APP_COMMIT }],
      ['Docs-Hub-Source: app-build', 'hub', { appCommit: undefined }],
    ])('takes no source from a note with "%s"', async (trailer, source, fields) => {
      const commit = await committed(await postAs(await build({ note: `Ghi chú\n\n${trailer}`, ...fields })))
      expect(await sourceOf(commit)).toMatchObject({ source, message: expect.stringContaining(`Ghi chú ${trailer}`) })
    })

    it.each([
      ['a short commit', { appCommit: '1a2b3c4' }],
      ['a trailer in the commit', { appCommit: `${APP_COMMIT}\nVercel-Deployment: dpl_1` }],
      ['a source of its own', { source: 'import' }],
    ])('refuses %s', async (_case, fields) => {
      const body = await build(fields)
      const head = content.headSha
      expect(await errorOf(await postAs(body))).toEqual({ status: 400, code: 'bad_request' })
      expect(content.headSha).toBe(head)
    })

    it("is refused from the owner's session, which publishes as the hub", async () => {
      const body = await build()
      const head = content.headSha
      expect(await errorOf(await postCommit(body))).toEqual({ status: 400, code: 'bad_request' })
      expect(content.headSha).toBe(head)
    })
  })

  describe('access of the page (D-41)', () => {
    const access = async () => (await db.select().from(pageAccess).where(eq(pageAccess.slug, 'cai-dat')))[0]
    beforeEach(async () => {
      const meta = { ...META, customer: 'Khách hàng A' }
      await content.push('Trang', { 'cai-dat': { meta }, 'so-tay': { meta: pageMeta('Sổ tay') } })
      await reconcileCatalog({ db, repo: content.repo })
      await db.insert(pageAccess).values({ slug: 'cai-dat', visibility: 'link', credVersion: 3 })
      await db.insert(shareLinks).values({ slug: 'cai-dat', tokenHash: 'h', expiresAt: new Date('2027-01-01') })
    })

    it('stays when the customer stays', async () => {
      const meta = { ...META, customer: 'Khách hàng A', title: 'Tên mới' }
      const baseTree = content.shaAt('pages/cai-dat')
      await committed(await postCommit(await commitBody({ 'index.html': 'mới' }, { meta, baseTree })))
      expect(await access()).toMatchObject({ visibility: 'link', credVersion: 3 })
      expect((await db.select().from(shareLinks))[0]?.revokedAt).toBeNull()
    })

    it('is reset when the page goes to another customer', async () => {
      const meta = { ...META, customer: 'Khách hàng B' }
      const answer = { baseTree: content.shaAt('pages/cai-dat'), customerChange: 'transfer' }
      await committed(await postCommit(await commitBody({ 'index.html': 'mới' }, { meta, ...answer })))
      expect(await access()).toMatchObject({ visibility: 'private', credVersion: 4 })
      expect((await db.select().from(shareLinks))[0]?.revokedAt).not.toBeNull()
    })

    it('is reset when a page is made under a slug whose removal no run has seen', async () => {
      await content.push('Xoá', { 'cai-dat': null })
      const meta = { ...META, customer: 'Khách hàng A' }
      await committed(await postCommit(await commitBody({ 'index.html': 'mới' }, { meta })))
      expect(await access()).toMatchObject({ visibility: 'private', credVersion: 4 })
    })
  })

  it.each([
    [500, {}, 502, 'github_error'],
    [403, { 'retry-after': '9' }, 429, 'github_busy'],
  ])('leaves main alone when GitHub answers %i on the way', async (status, headers, expected, code) => {
    silenceErrors()
    const body = await commitBody({ 'index.html': 'một' })
    const head = content.headSha
    for (const on of ['GET /repos', '/contents/', '/git/trees', '/git/commits', '/git/refs']) {
      content.failNext(status, { headers: headers as Record<string, string>, on })
      expect(await errorOf(await postCommit(body)), on).toEqual({ status: expected, code })
      expect(content.headSha).toBe(head)
    }
    expect(await pageRow('cai-dat')).toBeUndefined()
  })
})

describe('the Worker itself', () => {
  it('answers 503 github_not_configured everywhere while the GitHub App is not set up', async () => {
    silenceErrors()
    const { hub, send } = await createContentApp(content, defaultContentDeps)
    const commit = { slug: 'cai-dat', meta: META, files: [{ path: 'index.html', sha: UNKNOWN_SHA, size: 1 }] }
    const blob = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: blobBody('x') }
    const answers = [
      await hub('/api/publish/blobs', blob),
      await send('POST', '/api/publish/commit', { ...commit, baseTree: null }),
      await hub('/api/pages/cai-dat/meta'),
      await send('PUT', '/api/pages/cai-dat/meta', { meta: META, baseTree: UNKNOWN_SHA }),
      await hub('/api/pages/cai-dat/versions'),
      await hub(`/api/pages/cai-dat/versions/${UNKNOWN_SHA}/files`),
      await send('POST', '/api/pages/cai-dat/restore', { commit: UNKNOWN_SHA }),
      await hub(`/api/blobs/${UNKNOWN_SHA}`),
    ]
    for (const answer of answers) {
      expect(await errorOf(answer)).toEqual({ status: 503, code: 'github_not_configured' })
    }
  })

  it.each([
    ['POST', '/api/publish/blobs'],
    ['POST', '/api/publish/commit'],
    ['GET', '/api/pages/cai-dat/meta'],
    ['PUT', '/api/pages/cai-dat/meta'],
    ['GET', '/api/pages/cai-dat/versions'],
    ['GET', `/api/pages/cai-dat/versions/${UNKNOWN_SHA}/files`],
    ['POST', '/api/pages/cai-dat/restore'],
    ['GET', `/api/blobs/${UNKNOWN_SHA}`],
  ])('needs the owner session for %s %s', async (method, path) => {
    const init = { method, headers: { Origin: TEST_HUB_ORIGIN }, ...(method === 'GET' ? {} : { body: '{}' }) }
    const response = await exports.default.fetch(new Request(TEST_HUB_ORIGIN + path, init))
    expect(await errorOf(response)).toEqual({ status: 401, code: 'unauthorized' })
  })
})
