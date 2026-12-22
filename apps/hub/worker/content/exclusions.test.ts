// What a version made in the hub does to `syncExclude` of the page and to the copies of its data (docs/ARCHITECTURE.md
// §4.6): the list only grows while the page syncs, and a longer one is asked about before the copies are deleted.
import { env } from 'cloudflare:workers'
import { createDb, eq, kvCache, pages, syncSnapshots } from '@docs-hub/db'
import {
  type CommitResponse,
  gitBlobSha,
  type PageMeta,
  type PageMetaResponse,
  SYNC_EXCLUDE_MAX_PATTERNS,
  SYNC_EXCLUDE_PREFIX,
  toBase64,
} from '@docs-hub/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { type ContentApp, clearContentTables, createContentApp } from '../test/content-app.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'

const db = createDb(env.DB)
const SLUG = 'chi-tieu'
const PIN = 'localStorage:pin'
const WITH_PIN = { localStorage: ['pin'] }
const LONGER = { localStorage: ['pin', 'mã'] }
let content: FakeContentRepo
let app: ContentApp

beforeEach(async () => {
  await clearContentTables()
  content = createFakeContentRepo()
  app = await createContentApp(content)
})

type Exclude = PageMeta['syncExclude']
const metaWith = (syncExclude?: Exclude, fields: Partial<PageMeta> = {}) =>
  pageMeta('Sổ chi tiêu', { type: 'app', sync: true, ...(syncExclude && { syncExclude }), ...fields })

/** A `git push`; the catalog takes it over unless `isSeen` is false. */
async function push(syncExclude?: Exclude, fields: Partial<PageMeta> = {}, isSeen = true) {
  const page = { meta: metaWith(syncExclude, fields), site: fields.title ?? 'trang' }
  const commit = await content.push('Sửa trang', { [SLUG]: page })
  if (isSeen) await reconcileCatalog({ db, repo: content.repo })
  return commit
}

async function save(completedAt: Date | null = new Date()) {
  const row = { slug: SLUG, deviceId: 'd', size: 2, checksum: 'c', chunkCount: 1, uploadId: crypto.randomUUID() }
  await db.insert(syncSnapshots).values({ ...row, createdAt: new Date(), completedAt })
}
const copies = () => db.$count(syncSnapshots)

async function json<T>(response: Response): Promise<T> {
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body as T
}
const getMeta = async () => json<PageMetaResponse>(await app.hub(`/api/pages/${SLUG}/meta`))
const treeNow = () => content.shaAt(`pages/${SLUG}`) ?? ''
const written = () => JSON.parse(content.files()[`pages/${SLUG}/page.json`] ?? '') as PageMeta
/** The list in force, and what page.json lacks of it. */
async function noted() {
  const [row] = await db
    .select()
    .from(kvCache)
    .where(eq(kvCache.key, SYNC_EXCLUDE_PREFIX + SLUG))
  const { names, missing } = JSON.parse(row?.value ?? '{}') as { names?: string[]; missing?: string[] }
  return { names, missing }
}

type Answer = Record<string, unknown>
/** The three requests that make a version; each of them puts page.json with this list in place of the current one. */
const WAYS = {
  'PUT meta': (list: Exclude, answer: Answer = {}, fields?: Partial<PageMeta>) =>
    app.send('PUT', `/api/pages/${SLUG}/meta`, { meta: metaWith(list, fields), baseTree: treeNow(), ...answer }),
  'POST commit': async (list: Exclude, answer: Answer = {}, fields?: Partial<PageMeta>) => {
    const text = `${JSON.stringify(list)}`
    const bytes = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>
    await app.send('POST', '/api/publish/blobs', { content: toBase64(bytes), encoding: 'base64' })
    const files = [{ path: 'index.html', sha: await gitBlobSha(bytes), size: bytes.length }]
    const body = { slug: SLUG, meta: metaWith(list, fields), files, baseTree: treeNow(), ...answer }
    return app.send('POST', '/api/publish/commit', body)
  },
  restore: (_list: Exclude, answer: Answer = {}, _fields?: Partial<PageMeta>, commit = '') =>
    app.send('POST', `/api/pages/${SLUG}/restore`, { commit, ...answer }),
}
const EDITS = ['PUT meta', 'POST commit'] as const

describe('a name that the request leaves out while the page syncs', () => {
  it.each(EDITS)('stays in page.json and in force, and the answer says so: %s', async (way) => {
    await push(LONGER)
    await save()
    for (const [left, kept] of [
      [undefined, ['localStorage:mã', PIN]],
      [{ localStorage: ['mã'], indexedDB: [] }, [PIN]],
    ] as const) {
      const list = left && { localStorage: [...left.localStorage] }
      const answer = await json<CommitResponse>(await WAYS[way](list, {}, { title: `Tên ${kept.length}` }))
      expect(answer.keptExclusions).toEqual(kept)
      expect(written().syncExclude?.localStorage?.toSorted()).toEqual(['mã', 'pin'])
      expect(await noted()).toEqual({ names: ['localStorage:mã', PIN], missing: undefined })
    }
    expect(await copies()).toBe(1)
    // Nothing is left for the webhook to find.
    expect(await reconcileCatalog({ db, repo: content.repo })).toMatchObject({ updated: [] })
    const full = await json<CommitResponse>(await WAYS[way](LONGER, {}, { title: 'Đủ' }))
    expect(full).not.toHaveProperty('keptExclusions')
  })

  it.each(EDITS)('comes back into a page.json that a push has made without it: %s', async (way) => {
    await push(WITH_PIN)
    await save()
    expect(await getMeta()).toMatchObject({ meta: { syncExclude: WITH_PIN }, hasCopies: true })
    await push()
    const { meta, missingExclusions } = await getMeta()
    expect([meta.syncExclude, missingExclusions]).toEqual([undefined, [PIN]])

    // The same metadata as page.json has now.
    await json(await WAYS[way](undefined))

    expect(written().syncExclude).toEqual(WITH_PIN)
    expect(await noted()).toEqual({ names: [PIN], missing: undefined })
    expect(await getMeta()).not.toHaveProperty('missingExclusions')
    expect(await copies()).toBe(1)
  })

  it.each(EDITS)(
    'stays when it was declared before the page syncs, and this version turns sync on: %s',
    async (way) => {
      await push(WITH_PIN, { sync: false })
      const answer = await json<CommitResponse>(await WAYS[way](undefined))
      expect(answer.keptExclusions).toEqual([PIN])
      expect(written()).toMatchObject({ sync: true, syncExclude: WITH_PIN })
      expect(await noted()).toEqual({ names: [PIN], missing: undefined })
    },
  )

  it('stays when only page.json has it yet, or when a push adds it while the commit is made', async () => {
    await push()
    await push(WITH_PIN, {}, false)
    await json(await WAYS['PUT meta'](undefined))
    expect(written().syncExclude).toEqual(WITH_PIN)

    const old = await push(WITH_PIN, { title: 'Bản cũ' })
    await push(WITH_PIN, { title: 'Bản mới' })
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      await push(LONGER, { title: 'Thêm mã' }, false)
    })
    await json(await WAYS.restore(undefined, {}, {}, old))
    expect(written()).toMatchObject({ title: 'Bản cũ', syncExclude: LONGER })
  })

  it('goes with sync off, and stays off when sync is on again', async () => {
    await push(LONGER)
    await json(await WAYS['PUT meta'](undefined, {}, { sync: false }))
    expect([written().syncExclude, (await noted()).names]).toEqual([undefined, []])
    await json(await WAYS['PUT meta'](undefined))
    expect([written().syncExclude, (await noted()).names]).toEqual([undefined, []])
  })

  it('is refused when page.json cannot hold it any more', async () => {
    const full = Array.from({ length: SYNC_EXCLUDE_MAX_PATTERNS }, (_, i) => `k${i}`)
    await push(WITH_PIN)
    const head = content.headSha
    const response = await WAYS['PUT meta']({ localStorage: full })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'too_many_exclusions', exclusions: [PIN] } })
    expect(content.headSha).toBe(head)
  })
})

describe('a new name', () => {
  /** Refused with these names, and nothing has changed. */
  async function expectAsked(response: Response, names: string[]) {
    const body = await response.json()
    expect([response.status, body]).toMatchObject([409, { error: { code: 'copies_deletion_required' } }])
    expect((body as { error: { exclusions: string[] } }).error.exclusions).toEqual(names)
  }

  it.each(Object.keys(WAYS) as (keyof typeof WAYS)[])(
    'needs the word of the owner while there are copies: %s',
    async (way) => {
      // The version that is restored has the names; the page got rid of them in between.
      const old = await push(LONGER, { title: 'Bản cũ' })
      await push(undefined, { sync: false })
      await push()
      await save()
      const head = content.headSha
      const names = ['localStorage:mã', PIN]
      const send = (answer?: Answer) => WAYS[way](LONGER, answer, {}, old)

      await expectAsked(await send(), names)
      await expectAsked(await send({ deleteCopiesFor: [PIN] }), names)
      expect([content.headSha, await copies(), (await noted()).names]).toEqual([head, 1, []])

      await json(await send({ deleteCopiesFor: names }))
      expect([written().syncExclude, await copies()]).toEqual([LONGER, 0])
      expect((await noted()).names).toEqual(names)
    },
  )

  it('needs none without a complete copy, or when the page has no other name than before', async () => {
    await push()
    await save(null)
    await json(await WAYS['PUT meta'](WITH_PIN))
    await save()
    await json(await WAYS['PUT meta']({ localStorage: ['pin', 'pin'] }, {}, { title: 'Tên mới' }))
    expect(await copies()).toBe(1)
  })

  it('is not asked about when page.json has it already: the hub deletes the copies for that push anyway', async () => {
    await push({ localStorage: ['mã'] })
    await save()
    await push(LONGER, {}, false)
    await json(await WAYS['PUT meta'](LONGER, {}, { title: 'Tên mới' }))
    expect(await copies()).toBe(0)
  })

  it.each(EDITS)('is every name of the page when the hub has lost its note of the list: %s', async (way) => {
    await push(LONGER)
    await save()
    expect(await getMeta()).not.toHaveProperty('isListUnknown')
    await db.delete(kvCache)
    expect(await getMeta()).toMatchObject({ isListUnknown: true, hasCopies: true })
    const head = content.headSha
    const names = ['localStorage:mã', PIN]
    const send = (answer?: Answer) => WAYS[way](WITH_PIN, answer, { title: 'Tên mới' })

    await expectAsked(await send(), names)
    await expectAsked(await send({ deleteCopiesFor: [PIN] }), names)
    expect([content.headSha, await copies()]).toEqual([head, 1])

    await json(await send({ deleteCopiesFor: names }))
    expect([(await noted()).names, await copies()]).toEqual([names, 0])
    expect(await getMeta()).not.toHaveProperty('isListUnknown')
  })

  it('is asked about when the name of the customer is corrected, not when the page goes to another one', async () => {
    await push(undefined, { customer: 'Khách A' })
    await save()
    const change = (customerChange: string) =>
      WAYS['PUT meta'](WITH_PIN, { customerChange }, { customer: `Khách ${customerChange}` })
    await expectAsked(await change('rename'), [PIN])
    expect(await json(await change('transfer'))).toMatchObject({ accessReset: 'done' })
    expect(await copies()).toBe(0)
  })

  it('from a push deletes the copies without a question', async () => {
    await push()
    await save()
    await push(WITH_PIN)
    expect(await copies()).toBe(0)
  })
})

describe('a page given away that names its new customer already', () => {
  const TO_B: Answer = { customerChange: 'transfer', customer: { from: 'Khách A', to: 'Khách B' } }
  const give = (list: Exclude) => WAYS['PUT meta'](list, TO_B, { customer: 'Khách B' })

  beforeEach(async () => {
    await push(WITH_PIN, { customer: 'Khách A' })
    // Another device has corrected the name meanwhile.
    await json(await WAYS['PUT meta'](WITH_PIN, { customerChange: 'rename' }, { customer: 'Khách B' }))
    await save()
  })

  it('keeps its list, also when nothing else is left to write', async () => {
    const head = content.headSha
    expect(await json(await give(undefined))).toEqual({
      commit: head,
      accessReset: 'done',
      keptExclusions: [PIN],
    })
    expect([content.headSha, await copies()]).toEqual([head, 0])
    expect([written().syncExclude, (await noted()).names]).toEqual([WITH_PIN, [PIN]])
  })

  it('is not asked about its copies, which go before main moves', async () => {
    let left: number | undefined
    content.beforeRefUpdate(async () => {
      left = await copies()
    })
    expect(await json(await give(LONGER))).toMatchObject({ accessReset: 'done' })
    expect([left, (await noted()).names]).toEqual([0, ['localStorage:mã', PIN]])
  })

  it('loses nothing when its list is refused', async () => {
    const full = Array.from({ length: SYNC_EXCLUDE_MAX_PATTERNS }, (_, i) => `k${i}`)
    const response = await give({ localStorage: full })
    const { error } = (await response.json()) as { error: object }
    expect([response.status, error]).toMatchObject([409, { code: 'too_many_exclusions' }])
    expect(error).not.toHaveProperty('accessReset')
    expect(await copies()).toBe(1)
  })
})

describe('a version that is restored', () => {
  it.each<[string, Exclude, Exclude, boolean]>([
    ['from before the list', undefined, WITH_PIN, true],
    ['with a shorter list', WITH_PIN, { localStorage: ['pin', 'mã'], indexedDB: ['khoá'] }, true],
    ['from before the list, while the page does not sync', undefined, WITH_PIN, false],
  ])('keeps the list of now, its files and the copies: %s', async (_case, oldList, list, sync) => {
    const files = { 'site/cu.js': 'cũ', 'snapshot.json': '{"v":1}' }
    const old = await content.push('Bản cũ', { [SLUG]: { meta: metaWith(oldList, { title: 'Tên cũ' }), files } })
    await push(list, { sync })
    await save()

    expect(await json(await WAYS.restore(undefined, {}, {}, old))).toHaveProperty('keptExclusions')

    expect(written()).toMatchObject({ title: 'Tên cũ', sync: true, syncExclude: list })
    const now = content.files()
    expect(now).toMatchObject({ [`pages/${SLUG}/site/cu.js`]: 'cũ', [`pages/${SLUG}/snapshot.json`]: '{"v":1}' })
    // The catalog got the same list, so nothing is deleted, now or when the webhook comes.
    expect(await reconcileCatalog({ db, repo: content.repo })).toMatchObject({ updated: [] })
    expect(await copies()).toBe(1)
  })

  it('takes the list from the catalog when page.json is broken now', async () => {
    const old = await push()
    await push(WITH_PIN, { title: 'Bản mới' })
    await content.push('Hỏng', { [SLUG]: { meta: '{' } })
    await json(await WAYS.restore(undefined, {}, {}, old))
    expect(written().syncExclude).toEqual(WITH_PIN)
  })

  it.each([
    ['and the catalog has noticed', true],
    ['which the catalog has not seen', false],
  ])('brings the last list back with a page that was removed, %s', async (_case, isSeen) => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    const old = await push()
    await push(WITH_PIN)
    await content.push('Xoá', { [SLUG]: null })
    if (isSeen) await reconcileCatalog({ db, repo: content.repo })
    expect(await db.$count(pages)).toBe(isSeen ? 1 : 2)

    const answer = await json<CommitResponse>(await WAYS.restore(undefined, {}, {}, old))

    expect(answer.keptExclusions).toEqual([PIN])
    expect(written().syncExclude).toEqual(WITH_PIN)
    expect(await noted()).toEqual({ names: [PIN], missing: undefined })
  })

  it('leaves a page that is made anew in the hub after a removal with its own list only', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    const remove = async () => {
      await content.push('Xoá', { [SLUG]: null })
      await reconcileCatalog({ db, repo: content.repo })
    }
    await push(WITH_PIN)
    await remove()
    expect((await noted()).names).toEqual([PIN])
    await json(await WAYS['POST commit'](undefined, { baseTree: null }))
    expect([written().syncExclude, await noted()]).toEqual([undefined, { names: [], missing: undefined }])
    await remove()
    // A list without a name says nothing: only pages that had one leave a row.
    expect(await noted()).toEqual({ names: undefined, missing: undefined })
  })

  it('a push that brings a removed page back without the names leaves them to the next version from the hub', async () => {
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    await push(WITH_PIN)
    await content.push('Xoá', { [SLUG]: null })
    await reconcileCatalog({ db, repo: content.repo })
    await push()
    expect(await getMeta()).toMatchObject({ missingExclusions: [PIN] })
    await json(await WAYS['PUT meta'](undefined))
    expect([written().syncExclude, await noted()]).toEqual([WITH_PIN, { names: [PIN], missing: undefined }])
  })

  it('is the current one when the list is all that differs', async () => {
    const old = await push()
    await json(await WAYS['PUT meta'](WITH_PIN))
    const head = content.headSha
    const response = await WAYS.restore(undefined, {}, {}, old)
    expect(await response.json()).toMatchObject({ error: { code: 'already_current' } })
    expect(content.headSha).toBe(head)
  })
})
