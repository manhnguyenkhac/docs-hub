import { env } from 'cloudflare:workers'
import { createDb, eq, kvCache, pages, pageVersions, syncChunks, syncSnapshots } from '@docs-hub/db'
import { BACKUP_PROGRESS_KEY, excludeFingerprint, PageMetaSchema, SYNC_EXCLUDE_PREFIX } from '@docs-hub/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { beginChunk, isWaiting, nextBackupJob } from '../backup/snapshots.ts'
import { clearContentTables } from '../test/content-app.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { reconcileCatalog, recordCustomer, recordHubCommit } from './reconcile.ts'
import { heldExclusions, takeOverExclusions } from './sync-exclude.ts'

const db = createDb(env.DB)
const EDITED = new Date('2026-12-20T01:00:00Z')
let content: FakeContentRepo

beforeEach(async () => {
  await clearContentTables()
  content = createFakeContentRepo()
})

type Exclude = { localStorage?: string[]; indexedDB?: string[] }
const metaWith = (syncExclude?: Exclude, title = 'Sổ chi tiêu', sync = true) =>
  pageMeta(title, { type: 'app', sync, ...(syncExclude && { syncExclude }) })

/** Pushes a version of the page and lets the catalog take it over. */
async function push(syncExclude?: Exclude, title?: string, sync?: boolean) {
  await content.push('Sửa trang', { 'chi-tieu': { meta: metaWith(syncExclude, title, sync) } })
  const result = await reconcileCatalog({ db, repo: content.repo })
  expect(result.updated).toContain('chi-tieu')
}

/** A complete snapshot and an unfinished upload of a page. */
async function save(slug = 'chi-tieu') {
  const row = { slug, deviceId: 'd', size: 2, checksum: 'c', chunkCount: 1, createdAt: EDITED }
  const saved = await db
    .insert(syncSnapshots)
    .values([
      { ...row, uploadId: crypto.randomUUID(), completedAt: EDITED },
      { ...row, uploadId: crypto.randomUUID(), chunkCount: 2 },
    ])
    .returning({ id: syncSnapshots.id })
  await db.insert(syncChunks).values(saved.map(({ id }) => ({ snapshotId: id, idx: 0, data: '{}' })))
  return saved.map(({ id }) => id)
}

const slugsSaved = async () => (await db.select().from(syncSnapshots)).map((row) => row.slug)
const noteOf = async (slug = 'chi-tieu') =>
  (
    await db
      .select()
      .from(kvCache)
      .where(eq(kvCache.key, `${SYNC_EXCLUDE_PREFIX}${slug}`))
  )[0]?.value
const readNote = async (slug?: string) =>
  JSON.parse((await noteOf(slug)) ?? '{}') as { names?: string[]; fingerprint?: string; missing?: string[] }
const listOf = async (slug?: string) => (await readNote(slug)).names
const missingOf = async () => (await readNote()).missing

describe('snapshots of a page whose list of excluded data changes', () => {
  it('go with the first list, unfinished uploads included; other pages keep theirs', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay', { sync: true }) } })
    await push()
    expect(await listOf()).toEqual([])
    await save()
    const others = await save('so-tay')

    await push({ localStorage: ['pin'] })

    expect(await slugsSaved()).toEqual(['so-tay', 'so-tay'])
    expect((await db.select().from(syncChunks)).map((chunk) => chunk.snapshotId)).toEqual(others)
  })

  it('go only for the page whose list grew when one run takes over several pages', async () => {
    const both = (title: string, lists: Record<string, Exclude>) =>
      content.push(
        title,
        Object.fromEntries(Object.entries(lists).map(([slug, list]) => [slug, { meta: metaWith(list, title) }])),
      )
    await both('Bản đầu', { 'chi-tieu': { localStorage: ['pin'] }, 'so-tay': { localStorage: ['mã'] } })
    await reconcileCatalog({ db, repo: content.repo })
    await save()
    await save('so-tay')

    await both('Bản sau', { 'chi-tieu': { localStorage: ['pin', 'mã'] }, 'so-tay': { localStorage: ['mã'] } })
    expect((await reconcileCatalog({ db, repo: content.repo })).updated.sort()).toEqual(['chi-tieu', 'so-tay'])

    expect(await slugsSaved()).toEqual(['so-tay', 'so-tay'])
    expect([await listOf(), await listOf('so-tay')]).toEqual([
      ['localStorage:mã', 'localStorage:pin'],
      ['localStorage:mã'],
    ])
  })

  it.each<[string, Exclude, Exclude]>([
    ['a longer list', { localStorage: ['pin'] }, { localStorage: ['pin', 'nháp-*'] }],
    ['another name', { localStorage: ['pin'] }, { localStorage: ['mã'] }],
    ['the same name in the other storage', { localStorage: ['pin'] }, { indexedDB: ['pin'] }],
  ])('go with %s', async (_case, before, after) => {
    await push(before)
    await save()
    await push(after)
    expect(await slugsSaved()).toEqual([])
  })

  it('stay when the list changes its order or is not what changed', async () => {
    await push({ localStorage: ['pin', 'mã'], indexedDB: ['khoá'] })
    await save()
    await push({ indexedDB: ['khoá'], localStorage: ['mã', 'pin'] })
    await push({ indexedDB: ['khoá'], localStorage: ['mã', 'pin'] }, 'Tên mới')
    expect(await slugsSaved()).toHaveLength(2)
    expect(await missingOf()).toBeUndefined()
  })

  it('go when the hub itself makes the commit, before any webhook', async () => {
    await push()
    await save()
    const commit = await content.push('Đăng', { 'chi-tieu': { meta: metaWith({ indexedDB: ['khoá'] }) } })
    const meta = PageMetaSchema.parse(metaWith({ indexedDB: ['khoá'] }))
    const treeSha = content.shaAt('pages/chi-tieu', commit) ?? ''
    await recordHubCommit(db, { slug: 'chi-tieu', commit, treeSha, message: 'm', meta, created: false }, Date.now())
    expect(await slugsSaved()).toEqual([])
  })

  it('go in the middle of their backup, which then stops without a commit and takes the next snapshot', async () => {
    await push()
    const [id = 0] = await save()
    const job = await nextBackupJob(db, Date.now())
    expect(job?.snapshot.id).toBe(id)
    const progress = job?.progress ?? expect.fail('nothing to back up')
    await beginChunk(db, progress, Date.now())
    expect(await db.select().from(kvCache).where(eq(kvCache.key, BACKUP_PROGRESS_KEY))).toHaveLength(1)

    await push({ localStorage: ['pin'] })

    // What a run that is still busy with it asks before its next chunk and before the commit.
    expect(await beginChunk(db, progress, Date.now())).toBeNull()
    expect(await isWaiting(db, id)).toBe(false)
    const [next = 0] = await save()
    const later = Date.now() + 24 * 60 * 60 * 1000
    expect((await nextBackupJob(db, later))?.snapshot.id).toBe(next)
  })

  it('a page given to another customer keeps its new list, and a removed one leaves it for a restore', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await push({ localStorage: ['pin'] })
    const meta = { ...metaWith({ localStorage: ['pin'] }), customer: 'Khách hàng B' }
    await content.push('Khách khác', { 'chi-tieu': { meta } })
    expect((await reconcileCatalog({ db, repo: content.repo })).reassigned).toEqual(['chi-tieu'])
    expect(await listOf()).toEqual(['localStorage:pin'])

    await content.push('Xoá', { 'chi-tieu': null })
    await reconcileCatalog({ db, repo: content.repo })
    expect(await listOf()).toEqual(['localStorage:pin'])
    // Only a restore asks for it.
    expect((await heldExclusions(db, ['chi-tieu'])).size).toBe(0)
    const held = { names: ['localStorage:pin'], copies: false }
    expect(Object.fromEntries(await heldExclusions(db, ['chi-tieu'], true))).toEqual({ 'chi-tieu': held })
  })

  it('the list stays in force while the hub has only written the new customer of the page', async () => {
    await push({ localStorage: ['pin'] })
    await save()
    const write = {
      slug: 'chi-tieu',
      names: { from: null, to: 'Khách hàng B' },
      seen: null,
      reset: true,
      attempt: 'c'.repeat(40),
    }
    await recordCustomer(db, write, Date.now())
    expect(await slugsSaved()).not.toContain('chi-tieu')
    expect(await listOf()).toEqual(['localStorage:pin'])
  })

  it('a list from another version than the one in the catalog changes nothing', async () => {
    await push({ localStorage: ['pin'] })
    await save()
    const other = { slug: 'chi-tieu', treeSha: 'a'.repeat(40), sync: true, excluded: ['localStorage:cũ'] }
    const stale = await takeOverExclusions([other], new Map())
    await env.DB.batch(stale.map(({ sql, params }) => env.DB.prepare(sql).bind(...params)))
    expect(await slugsSaved()).toHaveLength(2)
    expect(await listOf()).toEqual(['localStorage:pin'])
  })

  it('stay when a name is only written with other code points, which sync.js does not tell apart', async () => {
    await push({ localStorage: ['m\u00e3'] })
    await save()
    await push({ localStorage: ['ma\u0303'] })
    expect(await slugsSaved()).toHaveLength(2)
  })

  it('the list is noted with the mark that sync.js sends for it; it can be read back, and be gone', async () => {
    const held = async () => Object.fromEntries(await heldExclusions(db, ['chi-tieu', 'khong-co']))
    await push(undefined, 'Chưa đồng bộ', false)
    expect(await noteOf()).toBeUndefined()
    expect(await held()).toEqual({ 'chi-tieu': { names: null, copies: false } })
    // The gate syncs no page without a row.
    await push()
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
    await push({ indexedDB: ['khoá: 1'], localStorage: ['pin', 'nháp:*'] })
    const names = ['indexedDB:khoá: 1', 'localStorage:nháp:*', 'localStorage:pin']
    expect(await readNote()).toEqual({ names, fingerprint: await excludeFingerprint(names) })
    const [complete = 0] = await save()
    expect(await held()).toEqual({ 'chi-tieu': { names, copies: true } })
    await db.delete(syncSnapshots).where(eq(syncSnapshots.id, complete))
    await push(undefined, 'Tắt', false)
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
    expect(await held()).toEqual({ 'chi-tieu': { names: [], copies: false } })
  })

  it('reads a page again that a hub from before this field has called invalid', async () => {
    const commit = await content.push('Trang mới', { 'chi-tieu': { meta: metaWith({ localStorage: ['pin'] }) } })
    const invalid = JSON.stringify({ 'chi-tieu': content.shaAt('pages/chi-tieu', commit) })
    await db.insert(kvCache).values([
      { key: 'catalog:content-head', value: commit },
      { key: 'catalog:invalid-trees', value: invalid },
    ])
    expect(await reconcileCatalog({ db, repo: content.repo })).toMatchObject({ updated: ['chi-tieu'], skipped: [] })
    expect(await listOf()).toEqual(['localStorage:pin'])
  })

  it('an unreadable note of the last list counts as none, and does not stop the catalog', async () => {
    await push({ localStorage: ['pin'] })
    await save()
    await db
      .update(kvCache)
      .set({ value: '{' })
      .where(eq(kvCache.key, `${SYNC_EXCLUDE_PREFIX}chi-tieu`))
    await push({ localStorage: ['pin'] }, 'Tên mới')
    expect(await slugsSaved()).toEqual([])
    expect(await listOf()).toEqual(['localStorage:pin'])
  })
})

describe('a name that a new page.json lacks', () => {
  const PIN = 'localStorage:pin'

  it.each<[string, Exclude | undefined, string[]]>([
    ['the whole field', undefined, [PIN, 'localStorage:mã']],
    ['an empty list', {}, [PIN, 'localStorage:mã']],
    ['one of the names', { localStorage: ['mã'] }, [PIN]],
  ])('stays in force while the page syncs, and is noted as missing: %s', async (_case, left, missing) => {
    await push({ localStorage: ['pin', 'mã'] })
    await save()
    const names = ['localStorage:mã', PIN]
    const fingerprint = await excludeFingerprint(names)

    await push(left)
    await push(left, 'Tên mới')
    expect(await readNote()).toEqual({ names, fingerprint, missing: missing.toSorted() })
    // They were made without what the names stand for.
    expect(await slugsSaved()).toHaveLength(2)

    await push({ localStorage: ['pin', 'mã'] })
    expect(await readNote()).toEqual({ names, fingerprint })
    expect(await slugsSaved()).toHaveLength(2)
  })

  it('stays next to a new one, which deletes the snapshots', async () => {
    await push({ localStorage: ['pin'] })
    await save()
    await push({ indexedDB: ['khoá'] })
    expect([await listOf(), await missingOf()]).toEqual([['indexedDB:khoá', PIN], [PIN]])
    expect(await slugsSaved()).toEqual([])
  })

  it('stays when the list was declared before the page syncs, and the version that turns sync on lacks it', async () => {
    await push({ localStorage: ['pin'] }, 'Khai trước', false)
    await push(undefined, 'Bật')
    const fingerprint = await excludeFingerprint([PIN])
    expect(await readNote()).toEqual({ names: [PIN], fingerprint, missing: [PIN] })
  })

  it('goes only with a version that does not sync, and stays off afterwards; what was saved stays', async () => {
    await push({ localStorage: ['pin', 'mã'] })
    await save()
    await push({ localStorage: ['mã'] }, 'Tắt', false)
    expect(await readNote()).toEqual({
      names: ['localStorage:mã'],
      fingerprint: await excludeFingerprint(['localStorage:mã']),
    })
    // Turning sync on takes nothing off.
    await push(undefined, 'Bật')
    expect([await listOf(), await missingOf()]).toEqual([['localStorage:mã'], ['localStorage:mã']])
    await push(undefined, 'Tắt', false)
    expect(await listOf()).toEqual([])
    await push(undefined, 'Bật')
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
    expect(await slugsSaved()).toHaveLength(2)

    // A name that was off the list in between: what was saved meanwhile may hold its data.
    await push({ localStorage: ['pin'] }, 'Tắt', false)
    expect(await slugsSaved()).toEqual([])
  })

  it('stays when the catalog never saw the version that did not sync', async () => {
    await push({ localStorage: ['pin'] })
    await content.push('Tắt', { 'chi-tieu': { meta: metaWith(undefined, 'Tắt', false) } })
    await push(undefined, 'Bật')
    expect([await listOf(), await missingOf()]).toEqual([[PIN], [PIN]])
  })

  it('stays when the same version is taken over twice, by the hub and by the webhook, in either order', async () => {
    await push({ localStorage: ['pin'] })
    const commit = await content.push('Đăng', { 'chi-tieu': { meta: metaWith() } })
    const treeSha = content.shaAt('pages/chi-tieu', commit) ?? ''
    const record = { slug: 'chi-tieu', commit, treeSha, message: 'm', created: false }
    const meta = PageMetaSchema.parse(metaWith())
    for (let i = 0; i < 2; i++) {
      await recordHubCommit(db, { ...record, meta }, Date.now())
      expect([await listOf(), await missingOf()]).toEqual([[PIN], [PIN]])
      await reconcileCatalog({ db, repo: content.repo })
      expect([await listOf(), await missingOf()]).toEqual([[PIN], [PIN]])
    }
  })

  it('stays when a push brings a removed page back without it, until a version that does not sync comes first', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    const remove = async () => {
      await content.push('Xoá', { 'chi-tieu': null })
      expect((await reconcileCatalog({ db, repo: content.repo })).removed).toEqual(['chi-tieu'])
    }
    await push({ localStorage: ['pin'] })
    await remove()
    await push(undefined, 'Trở lại')
    // The page goes by an empty list, so the gate refuses it.
    expect(await readNote()).toEqual({ names: [PIN], fingerprint: await excludeFingerprint([PIN]), missing: [PIN] })
    await push({ localStorage: ['pin'] }, 'Ghi lại tên')
    expect(await readNote()).toEqual({ names: [PIN], fingerprint: await excludeFingerprint([PIN]) })

    await remove()
    await push(undefined, 'Trở lại, chưa đồng bộ', false)
    await push(undefined, 'Bật')
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
  })

  it('does not stay with a page made anew in the hub, also when the webhook is there first', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await push({ localStorage: ['pin'] })
    await content.push('Xoá', { 'chi-tieu': null })
    await reconcileCatalog({ db, repo: content.repo })
    const commit = await content.push('Đăng', { 'chi-tieu': { meta: metaWith() } })
    await reconcileCatalog({ db, repo: content.repo })
    expect(await missingOf()).toEqual([PIN])
    const treeSha = content.shaAt('pages/chi-tieu', commit) ?? ''
    const record = { slug: 'chi-tieu', commit, treeSha, message: 'm', created: true, seen: null }
    await recordHubCommit(db, { ...record, meta: PageMetaSchema.parse(metaWith()) }, Date.now())
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
  })

  it('is not taken over from an earlier page with the same slug', async () => {
    await push({ localStorage: ['pin'] })
    const commit = await content.push('Đăng', { 'chi-tieu': { meta: metaWith() } })
    const treeSha = content.shaAt('pages/chi-tieu', commit) ?? ''
    const record = { slug: 'chi-tieu', commit, treeSha, message: 'm', created: false, isNewFolder: true }
    await recordHubCommit(db, { ...record, meta: PageMetaSchema.parse(metaWith()) }, Date.now())
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
  })
})

describe('the row of a page that syncs, without which the gate refuses it', () => {
  const reconcile = (maxPages?: number) => reconcileCatalog({ db, repo: content.repo, ...(maxPages && { maxPages }) })
  /** The fingerprints of the pages that sync, as the gate reads them. */
  const marks = async (slugs: string[]) => Promise.all(slugs.map(async (slug) => (await readNote(slug)).fingerprint))

  it.each([
    ['after somebody has emptied kv_cache', () => db.delete(kvCache)],
    [
      'for pages from before the hub wrote rows, when it reads the catalog with its new key for the first time',
      async () => {
        await db.delete(kvCache)
        await db.insert(kvCache).values({ key: 'catalog:content-head', value: content.headSha })
      },
    ],
  ])('comes back with the next run although nothing was pushed: %s', async (_case, lose) => {
    await content.push('Ba trang', {
      'chi-tieu': { meta: metaWith({ localStorage: ['pin'] }) },
      'doc-sach': { meta: metaWith() },
      'so-tay': { meta: metaWith(undefined, 'Sổ tay', false) },
    })
    await reconcile()
    await save()
    const before = await db.select().from(pages)
    const versions = await db.$count(pageVersions)
    const pin = await excludeFingerprint(['localStorage:pin'])
    await lose()
    expect(await marks(['chi-tieu', 'doc-sach'])).toEqual([undefined, undefined])

    // More pages than one run reads.
    expect(await reconcile(1)).toMatchObject({ updated: [], remaining: 1 })
    expect(await reconcile(1)).toMatchObject({ updated: [], remaining: 0 })

    expect(await marks(['chi-tieu', 'doc-sach', 'so-tay'])).toEqual([pin, '', undefined])
    expect(await reconcile()).toMatchObject({ upToDate: true })
    // Nobody is asked, so nothing may be deleted; and no page looks as if it had just been changed.
    expect(await slugsSaved()).toEqual(['chi-tieu', 'chi-tieu'])
    expect(await db.select().from(pages)).toEqual(before)
    expect(await db.$count(pageVersions)).toBe(versions)
  })

  it.each(['{', '[]', '{"names":[],"fingerprint":null}'])('comes back when it cannot be read: %s', async (value) => {
    await push()
    await db
      .update(kvCache)
      .set({ value })
      .where(eq(kvCache.key, `${SYNC_EXCLUDE_PREFIX}chi-tieu`))
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    expect((await reconcile()).updated).toEqual(['so-tay'])
    expect(await readNote()).toEqual({ names: [], fingerprint: '' })
  })

  it('is left alone when the hub has written a newer version in the meantime', async () => {
    await push()
    await db.delete(kvCache)
    const read = content.repo.readPageJson
    const repo = {
      ...content.repo,
      readPageJson: async (commit: string, slug: string) => {
        const text = await read(commit, slug)
        const newer = await content.push('Đăng', { 'chi-tieu': { meta: metaWith({ localStorage: ['pin'] }) } })
        const treeSha = content.shaAt('pages/chi-tieu', newer) ?? ''
        const meta = PageMetaSchema.parse(metaWith({ localStorage: ['pin'] }))
        const record = { slug: 'chi-tieu', commit: newer, treeSha, message: 'm', created: false }
        await recordHubCommit(db, { ...record, meta }, Date.now() + 1000)
        return text
      },
    }
    await reconcileCatalog({ db, repo })
    expect(await readNote()).toEqual({
      names: ['localStorage:pin'],
      fingerprint: await excludeFingerprint(['localStorage:pin']),
    })
    expect(await reconcile()).toMatchObject({ upToDate: false, updated: [] })
  })
})
