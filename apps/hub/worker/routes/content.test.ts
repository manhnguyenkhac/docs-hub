import { env } from 'cloudflare:workers'
import { createDb, eq, pageAccess, pages, pageVersions } from '@docs-hub/db'
import {
  GitTreeSchema,
  type PageMeta,
  type PageMetaResponse,
  PageMetaSchema,
  type PageVersion,
  siteFilesOf,
  type VersionsResponse,
} from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { type ContentApp, clearContentTables, createContentApp, errorOf } from '../test/content-app.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'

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
const reconcile = () => reconcileCatalog({ db, repo: content.repo })
const pageRow = async (slug: string) => (await db.select().from(pages).where(eq(pages.slug, slug)))[0]
const treeOf = (slug: string) => content.shaAt(`pages/${slug}`) ?? ''

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200)
  return (await response.json()) as T
}

async function versions(slug = 'cai-dat', query = ''): Promise<VersionsResponse> {
  return json(await app.hub(`/api/pages/${slug}/versions${query}`))
}

const setStatus = (commit: string, deployStatus: 'live' | 'failed') =>
  db.update(pageVersions).set({ deployStatus }).where(eq(pageVersions.commitSha, commit))

describe('GET /api/pages/:slug/meta', () => {
  it('answers page.json with the commit and tree it was read at', async () => {
    const commit = await content.push('Trang', { 'cai-dat': { meta: META } })
    const body = await json<PageMetaResponse>(await app.hub('/api/pages/cai-dat/meta'))
    expect(body).toEqual({
      meta: { ...META, entry: 'index.html', spa: false, sync: false },
      commit,
      tree: treeOf('cai-dat'),
    })
  })

  it('answers page_not_found for a free slug even before the repo has any page: the CLI then creates it', async () => {
    expect(await errorOf(await app.hub('/api/pages/trang-moi/meta'))).toEqual({ status: 404, code: 'page_not_found' })
  })

  it.each([
    ['a page that does not exist', 'chua-co', 404, 'page_not_found'],
    ['a name that is not a slug', '..%2Fso-tay', 404, 'page_not_found'],
    ['a broken page.json', 'hong', 409, 'invalid_meta'],
  ])('refuses %s', async (_case, slug, status, code) => {
    await content.push('Trang', { 'cai-dat': { meta: META }, hong: { meta: '{' } })
    expect(await errorOf(await app.hub(`/api/pages/${slug}/meta`))).toEqual({ status, code })
  })
})

describe('PUT /api/pages/:slug/meta', () => {
  const put = (meta: unknown, baseTree = treeOf('cai-dat'), slug = 'cai-dat') =>
    app.send('PUT', `/api/pages/${slug}/meta`, { meta, baseTree })

  it('changes page.json only and the catalog at once', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META, files: { 'snapshot.json': '{}' } } })
    const { 'pages/cai-dat/page.json': _old, ...before } = content.files()
    content.requests.length = 0

    const meta = { ...META, title: 'Tên mới', status: 'archived' }
    const { commit } = await json<{ commit: string }>(await put(meta))

    expect(content.headSha).toBe(commit)
    expect(content.commit(commit).message).toBe('meta(cai-dat): Tên mới\n\nDocs-Hub-Source: hub\n')
    const { 'pages/cai-dat/page.json': pageJson, ...after } = content.files()
    expect(after).toEqual(before)
    expect(JSON.parse(pageJson ?? '')).toMatchObject(meta)
    expect(await pageRow('cai-dat')).toMatchObject({ title: 'Tên mới', status: 'archived' })
    // Neither entry, spa nor sync changed: the file list does not matter and is not read.
    expect(content.requests.some((path) => path.includes('recursive'))).toBe(false)
  })

  it('gives out every field of page.json and writes every one back, the exclusions of sync included', async () => {
    const full = {
      $schema: '../../schema/page.schema.json',
      ...pageMeta('Sổ chi tiêu', { type: 'app', customer: 'Khách hàng B', summary: 'Mô tả', tags: ['a'] }),
      appliesTo: 'Phiên bản 2',
      verifiedAt: '2026-11-30',
      entry: 'app.html',
      spa: false,
      sync: true,
      syncExclude: { localStorage: ['nháp:*', '"<&>"'], indexedDB: ['khoá'] },
    }
    expect(Object.keys(full).sort()).toEqual(Object.keys(PageMetaSchema.shape).sort())
    await content.push('Trang', { 'cai-dat': { meta: full, files: { 'site/app.html': '' } } })

    const { meta } = await json<{ meta: PageMeta }>(await app.hub('/api/pages/cai-dat/meta'))
    await json(await put({ ...meta, title: 'Tên mới' }))

    expect(JSON.parse(content.files()['pages/cai-dat/page.json'] ?? '')).toEqual({ ...full, title: 'Tên mới' })
  })

  it('resets access when the customer changes', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    await reconcile()
    await db.insert(pageAccess).values([
      { slug: 'cai-dat', visibility: 'public', credVersion: 1 },
      { slug: 'so-tay', visibility: 'public', credVersion: 1 },
    ])
    const body = {
      meta: { ...META, customer: 'Khách hàng B' },
      baseTree: treeOf('cai-dat'),
      customerChange: 'transfer',
    }
    await json(await app.send('PUT', '/api/pages/cai-dat/meta', body))
    const access = await db.select().from(pageAccess).orderBy(pageAccess.slug)
    expect(access.map((row) => [row.slug, row.visibility, row.credVersion])).toEqual([
      ['cai-dat', 'private', 2],
      ['so-tay', 'public', 1],
    ])
  })

  it('refuses an edit based on an older version, also when the change arrives during the commit', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META } })
    const old = treeOf('cai-dat')
    await content.push('Sửa', { 'cai-dat': { meta: META, site: 'đã sửa' } })
    expect(await errorOf(await put({ ...META, title: 'Tên mới' }, old))).toEqual({ status: 409, code: 'page_changed' })

    content.beforeRefUpdate(() => content.push('Chen ngang', { 'cai-dat': { meta: META, site: 'lần hai' } }))
    expect(await errorOf(await put({ ...META, title: 'Tên mới' }))).toEqual({ status: 409, code: 'page_changed' })
    expect(JSON.parse(content.files()['pages/cai-dat/page.json'] ?? '')).toEqual(META)
  })

  it.each([
    [{ entry: 'app.html' }, [{ code: 'entry_missing', path: 'app.html' }]],
    [{ spa: true }, [{ code: 'spa_not_found_page', path: '404.html' }]],
    [{ sync: true }, [{ code: 'sync_service_worker', path: 'js/ngsw.json' }]],
  ])('checks %j against the files of the page', async (change, problems) => {
    const files = { 'site/404.html': '', 'site/js/ngsw.json': '{}', 'vercel/app.html': '' }
    const head = await content.push('Trang', { 'cai-dat': { meta: META, files } })
    expect(await errorOf(await put({ ...META, ...change }))).toEqual({ status: 400, code: 'invalid_site', problems })
    expect(content.headSha).toBe(head)
  })

  it('accepts a new entry that exists', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META, files: { 'site/app.html': '' } } })
    await json(await put({ ...META, entry: 'app.html' }))
    expect(JSON.parse(content.files()['pages/cai-dat/page.json'] ?? '')).toMatchObject({ entry: 'app.html' })
  })

  it('refuses to change such a field on a page with more files than one request can check', async () => {
    const files = Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`site/du-lieu/tep-so-${i}.json`, '1']))
    await content.push('Trang lớn', { 'cai-dat': { meta: META, files } })
    expect(await errorOf(await put({ ...META, spa: true }))).toEqual({
      status: 400,
      code: 'invalid_site',
      problems: [{ code: 'too_many_files' }],
    })
    await json(await put({ ...META, title: 'Tên mới' }))
  })

  it('turns sync off, but not on, for a page with files that the hub would not publish', async () => {
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`site/anh/${i}.png`, '1']))
    const files = { ...many, 'site/khoa.pem': 'x', 'site/ngsw.json': '{}' }
    await content.push('Trang lớn', { 'cai-dat': { meta: { ...META, sync: true }, files } })
    await json(await put({ ...META, sync: false }))
    expect(JSON.parse(content.files()['pages/cai-dat/page.json'] ?? '')).toMatchObject({ sync: false })
    expect(await errorOf(await put({ ...META, sync: true }))).toMatchObject({ status: 400, code: 'invalid_site' })
    // Another field that depends on the files is checked all the same.
    await content.push('Bật lại', { 'cai-dat': { meta: { ...META, sync: true }, files } })
    expect(await errorOf(await put({ ...META, sync: false, spa: true }))).toMatchObject({ code: 'invalid_site' })
  })

  it.each([
    ['a page that does not exist', 'chua-co', { meta: META, baseTree: UNKNOWN_SHA }, 404, 'page_not_found'],
    ['a missing baseTree', 'cai-dat', { meta: META }, 400, 'bad_request'],
    ['an unknown field', 'cai-dat', { meta: { ...META, password: 'x' }, baseTree: UNKNOWN_SHA }, 400, 'bad_request'],
  ])('refuses %s', async (_case, slug, body, status, code) => {
    await content.push('Trang', { 'cai-dat': { meta: META } })
    expect(await errorOf(await app.send('PUT', `/api/pages/${slug}/meta`, body))).toEqual({ status, code })
  })
})

describe('GET /api/pages/:slug/versions', () => {
  it('lists the commits of the page with source, time and deploy status', async () => {
    const first = await content.push('Thêm trang\n\nNội dung dài hơn.', { 'cai-dat': { meta: META } })
    await reconcile()
    await setStatus(first, 'live')
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await reconcile()
    const meta = { ...META, title: 'Tên mới' }
    const edit = await app.send('PUT', '/api/pages/cai-dat/meta', { meta, baseTree: treeOf('cai-dat') })
    const { commit: second } = await json<{ commit: string }>(edit)
    const unseen = await content.push('Sửa từ máy tính', { 'cai-dat': { meta: META, site: 'mới' } })

    expect(await versions()).toEqual({
      versions: [
        {
          commit: unseen,
          message: 'Sửa từ máy tính',
          createdAt: new Date(content.commit(unseen).committedAt).toISOString(),
          source: 'push',
          deployStatus: null,
          current: true,
        },
        {
          commit: second,
          message: 'meta(cai-dat): Tên mới',
          createdAt: new Date(content.commit(second).committedAt).toISOString(),
          source: 'hub',
          deployStatus: 'pending',
          current: false,
        },
        {
          commit: first,
          message: 'Thêm trang',
          createdAt: new Date(content.commit(first).committedAt).toISOString(),
          source: 'push',
          deployStatus: 'live',
          current: false,
        },
      ],
      nextPage: null,
    })
  })

  it('shows the status recorded at a later commit on the version it is about', async () => {
    const first = await content.push('Bản một', { 'cai-dat': { meta: META } })
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    // One push with two commits: the catalog records HEAD, which changed another page.
    await reconcile()
    await setStatus(content.headSha, 'live')
    const second = await content.push('Bản hai', { 'cai-dat': { meta: META, site: 'hai' } })
    await content.push('Trang khác nữa', { 'so-tay': { meta: pageMeta('Sổ tay'), site: 'hai' } })
    await reconcile()
    await setStatus(content.headSha, 'failed')

    const statuses = (list: PageVersion[]) => list.map((version) => [version.commit, version.deployStatus])
    expect(statuses((await versions()).versions)).toEqual([
      [second, 'failed'],
      [first, 'live'],
    ])
    expect(await db.select().from(pageVersions)).toHaveLength(4)
  })

  it('takes the newest record of a version, and lists it without one when the lookup fails', async () => {
    const commit = await content.push('Bản một', { 'cai-dat': { meta: META } })
    await reconcile()
    const later = await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    const record = { slug: 'cai-dat', commitSha: later, source: 'push', deployStatus: 'live' } as const
    await db.insert(pageVersions).values(record)
    expect((await versions()).versions).toMatchObject([{ commit, deployStatus: 'live' }])

    content.failNext(500, { on: `/commits?sha=${later}` })
    expect((await versions()).versions).toMatchObject([{ commit, deployStatus: 'pending' }])
  })

  it('puts versions imported from Vercel at their deploy time, after the current one (D-46)', async () => {
    const imported = (day: number) =>
      `feat(pages): import\n\nVercel-Deployment: dpl_${day}\nDeployed-At: 2026-11-${day}T03:00:00.000Z`
    const backup = await content.push('Sao lưu', { 'cai-dat': { meta: META } })
    const older = await content.push(imported(24), { 'cai-dat': { meta: META, site: 'cũ' } })
    const newer = await content.push(imported(25), { 'cai-dat': { meta: META, site: 'mới hơn' } })
    const current = await content.push('Trả về bản đang chạy', { 'cai-dat': { meta: META } })
    await reconcile()

    const list = (await versions()).versions
    expect(list.map((version) => [version.commit, version.source, version.current])).toEqual([
      [current, 'push', true],
      [backup, 'push', false],
      [newer, 'import', false],
      [older, 'import', false],
    ])
    expect(list[3]?.createdAt).toBe('2026-11-24T03:00:00.000Z')
  })

  it('pages through a long history, 30 versions at a time', async () => {
    for (let i = 1; i <= 31; i++) await content.push(`Bản ${i}`, { 'cai-dat': { meta: META, site: `${i}` } })
    await reconcile()

    const first = await versions()
    expect(first.versions).toHaveLength(30)
    expect(first.nextPage).toBe(2)
    const second = await versions('cai-dat', '?page=2')
    expect(second.versions).toMatchObject([{ message: 'Bản 1', current: false }])
    expect(second.nextPage).toBeNull()
    expect((await versions('cai-dat', '?page=3')).versions).toEqual([])
  })

  it('has no current version once the page is gone', async () => {
    await content.push('Hai trang', { 'cai-dat': { meta: META }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    await content.push('Xoá', { 'cai-dat': null })
    await reconcile()
    expect((await versions()).versions.map((version) => version.current)).toEqual([false, false])
  })

  it.each([
    ['a page without history', 'chua-co', '', 404, 'page_not_found'],
    ['page 0', 'cai-dat', '?page=0', 400, 'bad_request'],
    ['a page number that is not one', 'cai-dat', '?page=x', 400, 'bad_request'],
  ])('refuses %s', async (_case, slug, query, status, code) => {
    await content.push('Trang', { 'cai-dat': { meta: META } })
    expect(await errorOf(await app.hub(`/api/pages/${slug}/versions${query}`))).toEqual({ status, code })
  })
})

describe('GET /api/pages/:slug/versions/:commit/files', () => {
  it('passes on the tree of the page at that commit', async () => {
    const old = await content.push('Bản cũ', { 'cai-dat': { meta: META, files: { 'site/a/b.js': 'cũ' } } })
    await content.push('Bản mới', { 'cai-dat': { meta: META, site: 'mới' } })

    const response = await app.hub(`/api/pages/cai-dat/versions/${old}/files`)

    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    const tree = GitTreeSchema.parse(await json(response))
    expect(tree.sha).toBe(content.shaAt('pages/cai-dat', old))
    expect(siteFilesOf(tree).map((file) => [file.path, file.size])).toEqual([
      ['a/b.js', 3],
      ['index.html', 0],
    ])
  })

  it('answers 404 for a commit without the page, an unknown commit and a name that is not a SHA', async () => {
    const before = await content.push('Trang khác', { 'so-tay': { meta: META } })
    await content.push('Trang', { 'cai-dat': { meta: META } })
    for (const commit of [before, UNKNOWN_SHA, 'main', 'HEAD~1']) {
      const response = await app.hub(`/api/pages/cai-dat/versions/${commit}/files`)
      expect(await errorOf(response), commit).toEqual({ status: 404, code: 'version_not_found' })
    }
  })
})

describe('GET /api/blobs/:sha', () => {
  it('answers the bytes as a download that can never run, whatever GitHub says about them', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META, site: '<script>alert(1)</script>' } })
    const response = await app.hub(`/api/blobs/${content.shaAt('pages/cai-dat/site/index.html')}`)

    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toEqual({
      'cache-control': 'no-store',
      'content-disposition': 'attachment',
      'content-security-policy': "default-src 'none'; sandbox",
      'content-type': 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    })
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('<script>alert(1)</script>')
  })

  it('answers an empty file as an empty file', async () => {
    await content.push('Trang', { 'cai-dat': { meta: META, site: '' } })
    const response = await app.hub(`/api/blobs/${content.shaAt('pages/cai-dat/site/index.html')}`)
    expect([response.status, (await response.arrayBuffer()).byteLength]).toEqual([200, 0])
  })

  it('answers 404 for a blob the repo does not have and a name that is not a SHA', async () => {
    for (const sha of [UNKNOWN_SHA, 'HEAD', `${UNKNOWN_SHA}0`]) {
      expect(await errorOf(await app.hub(`/api/blobs/${sha}`)), sha).toEqual({ status: 404, code: 'blob_not_found' })
    }
  })

  it("passes on nothing of GitHub's error", async () => {
    silenceErrors()
    content.failNext(403, { headers: { 'retry-after': '20', 'x-secret': 'secret' } })
    const response = await app.hub(`/api/blobs/${UNKNOWN_SHA}`)
    expect(response.headers.get('retry-after')).toBe('20')
    expect(response.headers.has('x-secret')).toBe(false)
    expect(await errorOf(response)).toEqual({ status: 429, code: 'github_busy' })
  })
})

describe('POST /api/pages/:slug/restore', () => {
  const restore = (commit: string, slug = 'cai-dat') => app.send('POST', `/api/pages/${slug}/restore`, { commit })

  it('makes a new commit whose page folder is exactly the old one', async () => {
    const files = { 'site/cu.js': 'cũ', 'snapshot.json': '{"v":1}' }
    const old = await content.push('Bản cũ', { 'cai-dat': { meta: { ...META, title: 'Tên cũ' }, files } })
    const oldTree = treeOf('cai-dat')
    await content.push('Bản mới', { 'cai-dat': { meta: META, site: 'mới', files: { 'site/moi.js': 'mới' } } })
    const head = await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await reconcile()

    const { commit } = await json<{ commit: string }>(await restore(old))

    expect(content.headSha).toBe(commit)
    expect(content.commit(commit)).toMatchObject({
      message: `restore(cai-dat): về bản ${old.slice(0, 7)}\n\nDocs-Hub-Source: hub\n`,
      parents: [head],
    })
    expect(treeOf('cai-dat')).toBe(oldTree)
    expect(content.shaAt('pages/so-tay')).toBe(content.shaAt('pages/so-tay', head))
    expect(await pageRow('cai-dat')).toMatchObject({ title: 'Tên cũ' })
    expect((await versions()).versions[0]).toMatchObject({ commit, source: 'hub', deployStatus: 'pending' })
    expect(await reconcile()).toMatchObject({ updated: [] })
  })

  it('works when main moves meanwhile and brings back a page that was removed', async () => {
    const old = await content.push('Trang', { 'cai-dat': { meta: META }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    await content.push('Xoá', { 'cai-dat': null })
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      await content.push('Sửa sổ tay', { 'so-tay': { meta: pageMeta('Sổ tay'), site: 'mới' } })
    })

    await json(await restore(old))

    expect(treeOf('cai-dat')).toBe(content.shaAt('pages/cai-dat', old))
    expect(content.files()['pages/so-tay/site/index.html']).toBe('mới')
  })

  it('refuses the version the page already shows', async () => {
    const first = await content.push('Trang', { 'cai-dat': { meta: META } })
    const head = await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    for (const commit of [first, head]) {
      expect(await errorOf(await restore(commit))).toEqual({ status: 409, code: 'already_current' })
    }
    expect(content.headSha).toBe(head)
  })

  it('answers 404 for a commit without the page, outside main, or unknown', async () => {
    const before = await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await content.push('Trang', { 'cai-dat': { meta: META } })
    const branch = await content.pushToBranch('Bản nháp', { 'cai-dat': { meta: META, site: 'nháp' } })
    const head = await content.push('Sửa', { 'cai-dat': { meta: META, site: 'mới' } })
    for (const commit of [before, branch, UNKNOWN_SHA]) {
      expect(await errorOf(await restore(commit))).toEqual({ status: 404, code: 'version_not_found' })
    }
    expect(content.headSha).toBe(head)
  })

  it('refuses a version that could never be deployed and a body that is not a commit', async () => {
    const broken = await content.push('Hỏng', { 'cai-dat': { meta: '{' } })
    await content.push('Sửa', { 'cai-dat': { meta: META } })
    expect(await errorOf(await restore(broken))).toEqual({ status: 409, code: 'invalid_version' })
    expect(await errorOf(await restore('main'))).toEqual({ status: 400, code: 'bad_request' })
    expect(await errorOf(await restore(UNKNOWN_SHA, 'main'))).toEqual({ status: 404, code: 'page_not_found' })
  })
})
