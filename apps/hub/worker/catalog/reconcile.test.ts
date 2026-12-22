import { env } from 'cloudflare:workers'
import {
  createDb,
  eq,
  isNull,
  kvCache,
  pageAccess,
  pages,
  pageVersions,
  shareLinks,
  syncChunks,
  syncSnapshots,
} from '@docs-hub/db'
import { PageMetaSchema, SYNC_RESET_PREFIX } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_PAGE_PREFIX } from '../backup/snapshots.ts'
import { hubCommitMessage } from '../content/commit-message.ts'
import { GitHubApiError } from '../github/errors.ts'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { ContentRepoError } from './content-repo.ts'
import {
  CONTENT_HEAD_KEY,
  INVALID_TREES_KEY,
  type ReconcileOptions,
  reconcileCatalog,
  recordHubCommit,
} from './reconcile.ts'

const db = createDb(env.DB)
const cache = createD1KvCache(db)
let content: FakeContentRepo

beforeEach(async () => {
  await db.batch([
    db.delete(pages),
    db.delete(pageVersions),
    db.delete(pageAccess),
    db.delete(shareLinks),
    db.delete(syncSnapshots),
    db.delete(syncChunks),
    db.delete(kvCache),
  ])
  content = createFakeContentRepo()
})

afterEach(() => {
  vi.restoreAllMocks()
})

const reconcile = (options: Partial<ReconcileOptions> = {}) => reconcileCatalog({ db, repo: content.repo, ...options })

/** Slug → what tells the browsers that the page was reset since they last synced. */
const resetMarkers = async () => {
  const rows = (await db.select().from(kvCache)).filter((row) => row.key.startsWith(SYNC_RESET_PREFIX))
  expect(rows.every((row) => row.expiresAt === null)).toBe(true)
  return Object.fromEntries(rows.map((row) => [row.key.slice(SYNC_RESET_PREFIX.length), Number(row.value)]))
}
const pageRow = async (slug: string) => (await db.select().from(pages).where(eq(pages.slug, slug)))[0]
const versionsOf = (slug: string) => db.select().from(pageVersions).where(eq(pageVersions.slug, slug))
const accessOf = async (slug: string) => (await db.select().from(pageAccess).where(eq(pageAccess.slug, slug)))[0]
const pageJsonReads = () => content.requests.filter((path) => path.includes('/page.json'))

describe('reconcileCatalog', () => {
  it('adds every page of the content repo with a pending version at HEAD', async () => {
    const head = await content.push('Thêm hai trang', {
      'cai-dat': {
        meta: pageMeta('Cài đặt máy chủ', {
          summary: 'Hướng dẫn từng bước',
          customer: 'Khách hàng B',
          appliesTo: 'Phiên bản 2',
          verifiedAt: '2026-11-30',
          tags: ['Đồng bộ', 'mẫu'],
          spa: true,
        }),
      },
      'so-tay': { meta: pageMeta('Sổ tay', { type: 'handbook', status: 'draft' }) },
    })

    const result = await reconcile()

    expect(result).toEqual({
      commit: head,
      upToDate: false,
      updated: ['cai-dat', 'so-tay'],
      removed: [],
      reassigned: [],
      invalid: [],
      skipped: [],
      remaining: 0,
    })
    const row = await pageRow('cai-dat')
    expect(row).toMatchObject({
      title: 'Cài đặt máy chủ',
      type: 'runbook',
      project: 'Dự án A',
      customer: 'Khách hàng B',
      status: 'active',
      summary: 'Hướng dẫn từng bước',
      tags: ['Đồng bộ', 'mẫu'],
      appliesTo: 'Phiên bản 2',
      verifiedAt: '2026-11-30',
      entry: 'index.html',
      spa: true,
      sync: false,
    })
    expect(row?.searchText).toBe(
      'cai dat may chu huong dan tung buoc du an a khach hang b phien ban 2 dong bo mau cai-dat',
    )
    expect(await pageRow('so-tay')).toMatchObject({ type: 'handbook', status: 'draft', customer: null, summary: null })

    const [version] = await versionsOf('cai-dat')
    expect(version).toMatchObject({
      commitSha: head,
      message: 'Thêm hai trang',
      source: 'push',
      deployStatus: 'pending',
    })
    expect(version?.treeSha).toMatch(/^[0-9a-f]{40}$/)
    expect(row?.currentVersionId).toBe(version?.id)
    expect(await cache.get(CONTENT_HEAD_KEY)).toBe(head)
  })

  it('reads only the branch when HEAD is the last processed commit', async () => {
    await content.push('Trang đầu', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()
    content.requests.length = 0

    const result = await reconcile()

    expect(result).toMatchObject({ upToDate: true, updated: [], removed: [] })
    expect(content.requests).toEqual(['/repos/owner-test/docs-hub-content/branches/main'])
  })

  it('reads page.json only for folders whose tree changed', async () => {
    await content.push('Hai trang', {
      'cai-dat': { meta: pageMeta('Cài đặt') },
      'so-tay': { meta: pageMeta('Sổ tay') },
    })
    await reconcile()
    const [before] = await versionsOf('so-tay')
    content.requests.length = 0

    const head = await content.push('Sửa nội dung trang', { 'cai-dat': { meta: pageMeta('Cài đặt'), site: 'v2' } })
    const result = await reconcile()

    expect(result).toMatchObject({ updated: ['cai-dat'], removed: [], invalid: [] })
    expect(pageJsonReads()).toEqual([`/repos/owner-test/docs-hub-content/contents/pages/cai-dat/page.json?ref=${head}`])
    expect(await versionsOf('cai-dat')).toHaveLength(2)
    expect(await versionsOf('so-tay')).toEqual([before])
    expect((await pageRow('so-tay'))?.currentVersionId).toBe(before?.id)
  })

  it('applies an edited page.json to the catalog row and its search text', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()

    await content.push('Đổi tiêu đề', { 'cai-dat': { meta: pageMeta('Đồng bộ dữ liệu', { status: 'archived' }) } })
    await reconcile()

    const row = await pageRow('cai-dat')
    expect(row).toMatchObject({ title: 'Đồng bộ dữ liệu', status: 'archived' })
    expect(row?.searchText).toContain('dong bo du lieu')
    expect(row?.searchText).not.toContain('cai dat')
  })

  it('removes a deleted page and resets its access, share links and snapshots (D-41)', async () => {
    await content.push('Hai trang', {
      'cai-dat': { meta: pageMeta('Cài đặt') },
      'so-tay': { meta: pageMeta('Sổ tay') },
    })
    await reconcile()
    const past = new Date('2026-12-01T00:00:00Z')
    const future = new Date('2027-01-01T00:00:00Z')
    await db.batch([
      db.insert(pageAccess).values([
        { slug: 'cai-dat', visibility: 'password', passwordHash: 'hash', passwordSalt: 'salt', credVersion: 3 },
        { slug: 'so-tay', visibility: 'public', credVersion: 5 },
      ]),
      db.insert(shareLinks).values([
        { slug: 'cai-dat', tokenHash: 'link-a', expiresAt: future },
        { slug: 'cai-dat', tokenHash: 'link-b', expiresAt: future, revokedAt: past },
        { slug: 'so-tay', tokenHash: 'link-c', expiresAt: future },
      ]),
      db.insert(syncSnapshots).values([
        { uploadId: 'u1', slug: 'cai-dat', deviceId: 'd', size: 1, checksum: 'c', chunkCount: 1, createdAt: past },
        { uploadId: 'u2', slug: 'so-tay', deviceId: 'd', size: 1, checksum: 'c', chunkCount: 1, createdAt: past },
      ]),
    ])
    const snapshots = await db.select().from(syncSnapshots)
    await db.insert(syncChunks).values(snapshots.map((snapshot) => ({ snapshotId: snapshot.id, idx: 0, data: '{}' })))
    const backupTimes = ['cai-dat', 'so-tay'].map((slug) => `${BACKUP_PAGE_PREFIX}${slug}`)
    await db.insert(kvCache).values(backupTimes.map((key) => ({ key, value: '{}' })))
    const at = Date.parse('2026-12-10T08:00:00Z')

    await content.push('Xoá trang', { 'cai-dat': null })
    const result = await reconcile({ now: () => at })

    expect(result).toMatchObject({ updated: [], removed: ['cai-dat'], invalid: [], remaining: 0 })
    expect(await pageRow('cai-dat')).toBeUndefined()
    expect(await versionsOf('cai-dat')).toHaveLength(1)
    expect(await accessOf('cai-dat')).toMatchObject({
      visibility: 'private',
      passwordHash: null,
      passwordSalt: null,
      credVersion: 4,
    })
    const links = await db.select().from(shareLinks).where(eq(shareLinks.slug, 'cai-dat'))
    expect(links.map((link) => [link.tokenHash, link.revokedAt?.getTime()])).toEqual([
      ['link-a', at],
      ['link-b', past.getTime()],
    ])
    const left = await db.select().from(syncSnapshots)
    expect(left.map((snapshot) => snapshot.slug)).toEqual(['so-tay'])
    expect((await db.select().from(syncChunks)).map((chunk) => chunk.snapshotId)).toEqual([left[0]?.id])
    const keys = (await db.select().from(kvCache)).map((row) => row.key)
    expect(keys.filter((key) => backupTimes.includes(key))).toEqual([`${BACKUP_PAGE_PREFIX}so-tay`])
    // The browsers still hold the page's data: this tells them that it is from before the reset.
    expect(await resetMarkers()).toEqual({ 'cai-dat': Math.max(...snapshots.map((snapshot) => snapshot.id)) })
    // The other page keeps everything.
    expect(await pageRow('so-tay')).toBeDefined()
    expect(await accessOf('so-tay')).toMatchObject({ visibility: 'public', credVersion: 5 })
    expect((await db.select().from(shareLinks).where(eq(shareLinks.slug, 'so-tay')))[0]?.revokedAt).toBeNull()
  })

  it('gives a slug reused after deletion private access, a new cred_version and no live link (D-41)', async () => {
    await content.push('Trang cũ', {
      'cai-dat': { meta: pageMeta('Trang cũ') },
      'so-tay': { meta: pageMeta('Sổ tay') },
    })
    await reconcile()
    // A page without a page_access row is private with cred_version 1: cookies of the old page carry 1.
    await db.insert(shareLinks).values({ slug: 'cai-dat', tokenHash: 'old-link', expiresAt: new Date('2027-01-01') })

    await content.push('Xoá', { 'cai-dat': null })
    await reconcile()
    await content.push('Trang mới cùng slug', { 'cai-dat': { meta: pageMeta('Trang mới') } })
    const result = await reconcile()

    expect(result.updated).toEqual(['cai-dat'])
    expect(await pageRow('cai-dat')).toMatchObject({ title: 'Trang mới' })
    const access = await accessOf('cai-dat')
    expect(access).toMatchObject({ visibility: 'private' })
    expect(access?.credVersion).toBeGreaterThan(1)
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.slug, 'cai-dat'))
    expect(link?.revokedAt).not.toBeNull()

    // Deleting it again moves cred_version on, so cookies of the second page stop working too, and browsers notice it
    // even though nothing was ever synced.
    const { 'cai-dat': marker = 0 } = await resetMarkers()
    expect(marker).toBeGreaterThan(0)
    await content.push('Xoá lần hai', { 'cai-dat': null })
    await reconcile()
    expect((await accessOf('cai-dat'))?.credVersion).toBe((access?.credVersion ?? 0) + 1)
    expect(await resetMarkers()).toEqual({ 'cai-dat': marker + 1 })
  })

  it('resets access when a folder is re-created for another customer before any run saw the deletion', async () => {
    await content.push('Trang khách A', {
      'cai-dat': { meta: pageMeta('Cài đặt A', { customer: 'Khách hàng A' }) },
      'so-tay': { meta: pageMeta('Sổ tay') },
    })
    await reconcile()
    await db.batch([
      db.insert(pageAccess).values({ slug: 'cai-dat', visibility: 'link', credVersion: 3 }),
      db.insert(shareLinks).values({ slug: 'cai-dat', tokenHash: 'link-a', expiresAt: new Date('2027-01-01') }),
    ])
    const snapshot = { slug: 'cai-dat', deviceId: 'may-a', size: 1, checksum: 'x', chunkCount: 1 }
    await db.insert(syncSnapshots).values({ ...snapshot, id: 41, uploadId: 'lan-a', createdAt: new Date(0) })
    const at = Date.parse('2026-12-10T09:00:00Z')

    // Deleted and re-created in one push: the run only sees a changed tree.
    await content.push('Trang khách B', { 'cai-dat': { meta: pageMeta('Cài đặt B', { customer: 'Khách hàng B' }) } })
    const result = await reconcile({ now: () => at })

    expect(result).toMatchObject({ updated: ['cai-dat'], removed: [], reassigned: ['cai-dat'] })
    expect(await pageRow('cai-dat')).toMatchObject({ title: 'Cài đặt B', customer: 'Khách hàng B' })
    expect(await accessOf('cai-dat')).toMatchObject({ visibility: 'private', credVersion: 4 })
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.slug, 'cai-dat'))
    expect(link?.revokedAt?.getTime()).toBe(at)
    expect(await resetMarkers()).toEqual({ 'cai-dat': 41 })

    // An edit that keeps the customer keeps the access.
    await db.update(pageAccess).set({ visibility: 'public' }).where(eq(pageAccess.slug, 'cai-dat'))
    await content.push('Sửa nội dung', { 'cai-dat': { meta: pageMeta('Cài đặt B2', { customer: 'Khách hàng B' }) } })
    expect(await reconcile()).toMatchObject({ updated: ['cai-dat'], reassigned: [] })
    expect(await accessOf('cai-dat')).toMatchObject({ visibility: 'public', credVersion: 4 })
    expect(await resetMarkers()).toEqual({ 'cai-dat': 41 })
  })

  it('brings back a page restored with its old content', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    await reconcile()
    await content.push('Xoá nhầm', { 'cai-dat': null })
    await reconcile()

    const head = await content.push('Revert', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const result = await reconcile()

    expect(result.updated).toEqual(['cai-dat'])
    const row = await pageRow('cai-dat')
    const versions = await versionsOf('cai-dat')
    expect(versions.map((version) => version.commitSha)).toContain(head)
    expect(versions[0]?.treeSha).toBe(versions[1]?.treeSha)
    expect(row?.currentVersionId).toBe(versions.find((version) => version.commitSha === head)?.id)
  })

  it.each([
    ['broken JSON', '{"title": '],
    ['a schema error', JSON.stringify(pageMeta('Trang', { type: 'slides' }))],
    ['an unknown field', JSON.stringify(pageMeta('Trang', { visibility: 'public' }))],
    ['no page.json', null],
  ])('keeps the catalog row as it was when page.json has %s', async (_case, meta) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()
    const before = await pageRow('cai-dat')

    const head = await content.push('Hỏng page.json', { 'cai-dat': { meta } })
    const result = await reconcile()

    expect(result).toMatchObject({ updated: [], removed: [], invalid: ['cai-dat'], remaining: 0 })
    expect(await pageRow('cai-dat')).toEqual(before)
    expect(await versionsOf('cai-dat')).toHaveLength(1)
    expect(await cache.get(CONTENT_HEAD_KEY)).toBe(head)
    expect(warn).toHaveBeenCalledWith(`Catalog: page.json of "cai-dat" is missing or invalid at ${head.slice(0, 7)}`)
  })

  it('does not add a new page whose page.json is invalid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') }, nhap: { meta: '{' } })

    const result = await reconcile()

    expect(result).toMatchObject({ updated: ['cai-dat'], invalid: ['nhap'] })
    expect(await pageRow('nhap')).toBeUndefined()
  })

  it('leaves pages beyond the per-run limit for the next run and only then moves the pointer', async () => {
    const head = await content.push('Ba trang', {
      a: { meta: pageMeta('A') },
      b: { meta: pageMeta('B') },
      c: { meta: pageMeta('C') },
    })

    const first = await reconcile({ maxPages: 2 })
    expect(first).toMatchObject({ updated: ['a', 'b'], remaining: 1 })
    expect(await cache.get(CONTENT_HEAD_KEY)).toBeNull()
    content.requests.length = 0

    const second = await reconcile({ maxPages: 2 })
    expect(second).toMatchObject({ updated: ['c'], remaining: 0 })
    expect(pageJsonReads()).toHaveLength(1)
    expect(await cache.get(CONTENT_HEAD_KEY)).toBe(head)
  })

  it('skips a page whose page.json stays invalid, so it never holds back the others or the pointer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const head = await content.push('Ba trang', {
      a: { meta: '{' },
      b: { meta: pageMeta('B') },
      c: { meta: pageMeta('C') },
    })

    expect(await reconcile({ maxPages: 1 })).toMatchObject({ updated: [], invalid: ['a'], remaining: 2 })
    expect(await reconcile({ maxPages: 1 })).toMatchObject({ updated: ['b'], skipped: ['a'], remaining: 1 })
    expect(await reconcile({ maxPages: 1 })).toMatchObject({ updated: ['c'], skipped: ['a'], remaining: 0 })
    expect(await cache.get(CONTENT_HEAD_KEY)).toBe(head)
    expect(pageJsonReads().filter((path) => path.includes('/a/'))).toHaveLength(1)

    // The next push that leaves the invalid folder alone does not read it again.
    content.requests.length = 0
    await content.push('Trang khác', { d: { meta: pageMeta('D') } })
    expect(await reconcile()).toMatchObject({ updated: ['d'], invalid: [], skipped: ['a'] })
    expect(pageJsonReads().some((path) => path.includes('/a/'))).toBe(false)
  })

  it('reads a skipped page again once its folder changes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await content.push('Hỏng', { 'cai-dat': { meta: '{' } })
    expect(await reconcile()).toMatchObject({ invalid: ['cai-dat'] })

    await content.push('Sửa page.json', { 'cai-dat': { meta: pageMeta('Cài đặt') } })

    expect(await reconcile()).toMatchObject({ updated: ['cai-dat'], invalid: [], skipped: [] })
    expect((await pageRow('cai-dat'))?.title).toBe('Cài đặt')
    expect(await cache.get(INVALID_TREES_KEY)).toBe('{}')
  })

  it('refuses a pages/ folder with no page folder left instead of removing every page', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await content.pushOtherEntry('README.md', 'file')
    await reconcile()
    await content.push('Xoá trang cuối', { 'cai-dat': null })

    await expect(reconcile()).rejects.toBeInstanceOf(ContentRepoError)

    expect(await pageRow('cai-dat')).toBeDefined()
    expect(await accessOf('cai-dat')).toBeUndefined()
  })

  it('ignores entries of pages/ that are not page folders', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await content.pushOtherEntry('README.md', 'file')
    await content.pushOtherEntry('Bad_Slug', 'dir')
    await content.pushOtherEntry('api', 'dir')

    const result = await reconcile()

    expect(result.updated).toEqual(['cai-dat'])
    expect((await db.select({ slug: pages.slug }).from(pages)).map((row) => row.slug)).toEqual(['cai-dat'])
  })

  it('keeps the source and deploy status of a version the hub already recorded for the commit', async () => {
    const head = await content.push('Đăng từ hub', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await db.insert(pageVersions).values({
      slug: 'cai-dat',
      commitSha: head,
      message: 'Đăng từ hub',
      source: 'hub',
      deployStatus: 'live',
    })

    await reconcile()

    const versions = await versionsOf('cai-dat')
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ source: 'hub', deployStatus: 'live' })
    expect(versions[0]?.treeSha).toMatch(/^[0-9a-f]{40}$/)
    expect((await pageRow('cai-dat'))?.currentVersionId).toBe(versions[0]?.id)
    // The row now records the tree, so the next commit that leaves the page alone reads nothing.
    content.requests.length = 0
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await reconcile()
    expect(pageJsonReads().some((path) => path.includes('/cai-dat/'))).toBe(false)
  })

  it('takes source hub from the commit only for the page the commit names', async () => {
    const message = hubCommitMessage('publish', 'cai-dat', 'Cài đặt')
    // Two pages changed since the last run: one by the hub's commit at HEAD, the other by a push before it.
    await content.push('Sửa sổ tay', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await content.push(message, { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()
    expect(await versionsOf('cai-dat')).toMatchObject([{ source: 'hub', deployStatus: 'pending', message }])
    expect(await versionsOf('so-tay')).toMatchObject([{ source: 'push' }])
  })

  it('takes source app-build from the commit when the hub could not record it', async () => {
    await content.push(hubCommitMessage('publish', 'cai-dat', 'Build', 'c'.repeat(40)), {
      'cai-dat': { meta: pageMeta('Cài đặt') },
    })
    await reconcile()
    expect(await versionsOf('cai-dat')).toMatchObject([{ source: 'app-build' }])
  })

  it('cuts a long commit message', async () => {
    await content.push('x'.repeat(5000), { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()
    expect((await versionsOf('cai-dat'))[0]?.message).toHaveLength(1000)
  })

  it('changes nothing when GitHub fails', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()
    await content.push('Xoá', { 'cai-dat': null })

    content.failNext(500)
    await expect(reconcile()).rejects.toMatchObject({ name: 'GitHubApiError', status: 500 })
    vi.spyOn(content.repo, 'listPageDirs').mockRejectedValueOnce(new GitHubApiError(502, 'GitHub GET returned 502'))
    await expect(reconcile()).rejects.toMatchObject({ name: 'GitHubApiError', status: 502 })

    expect(await pageRow('cai-dat')).toBeDefined()
    expect(await accessOf('cai-dat')).toBeUndefined()
  })

  it('treats a missing pages/ folder as an error, never as an empty catalog', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await reconcile()
    await content.push('Xoá trang cuối', { 'cai-dat': null })

    await expect(reconcile()).rejects.toBeInstanceOf(GitHubApiError)

    expect(await pageRow('cai-dat')).toBeDefined()
  })

  it('writes nothing when a page.json read fails', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') }, 'so-tay': { meta: pageMeta('Sổ tay') } })
    vi.spyOn(content.repo, 'readPageJson').mockRejectedValueOnce(new ContentRepoError('boom'))

    await expect(reconcile()).rejects.toBeInstanceOf(ContentRepoError)

    expect(await db.select().from(pages)).toEqual([])
    expect(await db.select().from(pageVersions)).toEqual([])
    expect(await cache.get(CONTENT_HEAD_KEY)).toBeNull()
  })
})

describe('recordHubCommit', () => {
  const record = async (commit: string, title: string) =>
    recordHubCommit(
      db,
      {
        slug: 'cai-dat',
        commit,
        treeSha: content.shaAt('pages/cai-dat', commit) ?? '',
        message: 'm',
        meta: PageMetaSchema.parse(pageMeta(title)),
        created: false,
      },
      Date.now(),
    )

  it('is not undone by a run that read HEAD just before the commit', async () => {
    await content.push('Trang cũ', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await db.insert(shareLinks).values({ slug: 'cai-dat', tokenHash: 'h', expiresAt: new Date(Date.now() + 60_000) })
    const repo = {
      ...content.repo,
      head: async () => {
        const head = await content.repo.head()
        await record(await content.push('Trang mới', { 'cai-dat': { meta: pageMeta('Vừa đăng') } }), 'Vừa đăng')
        return head
      },
    }

    const result = await reconcile({ repo })

    expect(result.removed).toEqual([])
    expect((await pageRow('cai-dat'))?.title).toBe('Vừa đăng')
    expect(await db.select().from(shareLinks).where(isNull(shareLinks.revokedAt))).toHaveLength(1)
  })

  it('lets the next run repair a catalog left at the older of two commits recorded out of order', async () => {
    const first = await content.push('Một', { 'cai-dat': { meta: pageMeta('Bản một') } })
    const second = await content.push('Hai', { 'cai-dat': { meta: pageMeta('Bản hai') } })
    await record(second, 'Bản hai')
    // The webhook of the second commit has already run when the first request gets to its catalog write.
    await reconcile()
    await record(first, 'Bản một')
    expect((await pageRow('cai-dat'))?.title).toBe('Bản một')

    await reconcile()

    expect((await pageRow('cai-dat'))?.title).toBe('Bản hai')
    expect(await versionsOf('cai-dat')).toHaveLength(2)
  })
})
