import { env } from 'cloudflare:workers'
import { createDb, eq, kvCache, pageAccess, pages, shareLinks, sql, syncChunks, syncSnapshots } from '@docs-hub/db'
import { type CustomerChange, gitBlobSha, PageMetaSchema, toBase64 } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RENAME_NOTE_MS } from '../catalog/customer.ts'
import { reconcileCatalog, recordHubCommit } from '../catalog/reconcile.ts'
import { type ContentApp, clearContentTables, createContentApp } from '../test/content-app.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { addSnapshot } from '../test/snapshots.ts'
import { hubCommitMessage } from './commit-message.ts'
import { commitPage, pageJsonEntry } from './commit-page.ts'

// Another customer name corrects the old one or gives the page to somebody else: what stays and what goes, whatever the
// order in which the hub and the push webhook write the catalog.

const db = createDb(env.DB)
const A = 'Khách hàng A'
const B = 'Khách hàng B'
const SLUG = 'cai-dat'
const metaOf = (customer: string | null, title = 'Cài đặt máy chủ') => pageMeta(title, customer ? { customer } : {})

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
/** What the push webhook and the cron do. */
const reconcile = (now = Date.now()) => reconcileCatalog({ db, repo: content.repo, now: () => now })
const treeOf = () => content.shaAt(`pages/${SLUG}`) ?? ''
const pageRow = async () => (await db.select().from(pages).where(eq(pages.slug, SLUG)))[0]
const customerInCatalog = async () => (await pageRow())?.customer
/** The notes of corrected names on the page. */
const noted = () =>
  db
    .select()
    .from(kvCache)
    .where(sql`${kvCache.key} LIKE ${`customer:rename:${SLUG}:%`}`)

/** The page of `customer` in the catalog, with a share link and saved data; returns an older version for customer B. */
async function pageOf(customer: string | null, visibility: 'link' | 'gone' = 'link'): Promise<string> {
  const old = await content.push('Bản cũ', { [SLUG]: { meta: metaOf(B), site: 'cũ' } })
  await content.push('Trang', { [SLUG]: { meta: metaOf(customer) }, 'so-tay': { meta: pageMeta('Sổ tay') } })
  await reconcile()
  await saveAccessAndData(visibility)
  return old
}

async function saveAccessAndData(visibility: 'link' | 'gone' = 'link') {
  await db.insert(pageAccess).values({ slug: SLUG, visibility, credVersion: 3 })
  await db.insert(shareLinks).values({ slug: SLUG, tokenHash: 'h', expiresAt: new Date('2027-01-01') })
  await addSnapshot(db, SLUG, '{"v":1,"localStorage":[["ghi-chu","của khách"]],"indexedDB":[]}', new Date())
}

/** What the customer of the page had. */
async function kept() {
  const [access] = await db.select().from(pageAccess).where(eq(pageAccess.slug, SLUG))
  const [link] = await db.select().from(shareLinks)
  const data = [...(await db.select().from(syncSnapshots)), ...(await db.select().from(syncChunks))]
  return {
    visibility: access?.visibility,
    cookiesValid: access?.credVersion === 3,
    linkWorks: link?.revokedAt === null,
    data: data.length,
  }
}
const EVERYTHING = { visibility: 'link', cookiesValid: true, linkWorks: true, data: 2 }
const NOTHING = { visibility: 'private', cookiesValid: false, linkWorks: false, data: 0 }

const putMeta = (meta: object, customerChange?: string) =>
  app.send('PUT', `/api/pages/${SLUG}/meta`, { meta, baseTree: treeOf(), customerChange })

async function publish(meta: object, customerChange?: string, baseTree: string | null = treeOf()) {
  const bytes = new Uint8Array(new TextEncoder().encode('bản mới'))
  await app.send('POST', '/api/publish/blobs', { content: toBase64(bytes), encoding: 'base64' })
  const files = [{ path: 'index.html', sha: await gitBlobSha(bytes), size: bytes.length }]
  content.requests.length = 0
  return app.send('POST', '/api/publish/commit', { slug: SLUG, meta, files, baseTree, customerChange })
}

const restore = (commit: string, customerChange?: string) =>
  app.send('POST', `/api/pages/${SLUG}/restore`, { commit, customerChange })

/** Every request that gives the page of customer A to customer B. */
const REQUESTS: [string, (old: string, customerChange?: string) => Promise<Response>][] = [
  ['a metadata change', (_old, customerChange) => putMeta(metaOf(B), customerChange)],
  ['a publish', (_old, customerChange) => publish(metaOf(B), customerChange)],
  ['a restore', (old, customerChange) => restore(old, customerChange)],
]

/** Checks a successful commit; `accessReset` null means the answer has none. */
async function committed(response: Response, accessReset?: string | null): Promise<string> {
  expect(response.status).toBe(200)
  const body = (await response.json()) as { commit: string; accessReset?: string }
  expect(body.commit).toBe(content.headSha)
  if (accessReset !== undefined) expect(body).toEqual({ commit: body.commit, ...(accessReset && { accessReset }) })
  return body.commit
}

/** A D1 whose next `failures` batches fail, as a lost connection to the database would. */
function failingDb(failures: number) {
  let left = failures
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (left-- > 0) throw new Error('D1 is not answering')
          return target.batch(statements)
        }
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return createDb(d1)
}

/** commitPage as PUT /meta calls it, on a D1 that fails `failures` batches first. */
function changeCustomer(customer: string | null, answer: CustomerChange, failures = 2) {
  silenceErrors()
  const meta = PageMetaSchema.parse(metaOf(customer))
  return commitPage(
    failingDb(failures),
    content.pageRepo,
    {
      slug: SLUG,
      meta,
      message: hubCommitMessage('meta', SLUG, meta.title),
      customerChange: answer,
      check() {},
      entries: async () => [pageJsonEntry(SLUG, meta)],
    },
    Date.now(),
  )
}

/** Runs the webhook after `main` has moved and before the hub writes its own commit into the catalog. */
function webhookFirst() {
  const { pageFolder } = content.pageRepo
  vi.spyOn(content.pageRepo, 'pageFolder')
    .mockImplementationOnce(pageFolder)
    .mockImplementationOnce(async (...args) => {
      await reconcile()
      return pageFolder(...args)
    })
}

/** The hub's own write of the catalog is lost. */
function loseRecord() {
  silenceErrors()
  const { pageFolder } = content.pageRepo
  vi.spyOn(content.pageRepo, 'pageFolder').mockImplementationOnce(pageFolder).mockRejectedValueOnce(new Error('lost'))
}

describe.each(REQUESTS)('%s with another customer', (_name, send) => {
  it('asks what it means and writes nothing', async () => {
    const old = await pageOf(A)
    const head = content.headSha
    content.requests.length = 0

    const response = await send(old)

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: {
        code: 'customer_change_required',
        message:
          'The customer changed. Only the owner of the page can say whether the name was corrected (rename) or the page goes to another customer (transfer): ask them, never choose for them',
        customer: { from: A, to: B },
      },
    })
    expect(content.headSha).toBe(head)
    expect(content.requests.filter((path) => /\/git\/(trees|commits|refs)/.test(path))).toEqual([])
    expect(await noted()).toEqual([])
    expect([await customerInCatalog(), await kept()]).toEqual([A, EVERYTHING])
  })

  it('keeps everything when only the name is corrected, also when the webhook comes after it', async () => {
    const old = await pageOf(A)
    await committed(await send(old, 'rename'), null)
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([B, EVERYTHING, []])
    expect(await reconcile()).toMatchObject({ updated: [], reassigned: [] })
    expect(await kept()).toEqual(EVERYTHING)
  })

  it('resets the page when it goes to somebody else, and says so', async () => {
    const old = await pageOf(A)
    await committed(await send(old, 'transfer'), 'done')
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
    expect(await reconcile()).toMatchObject({ updated: [], reassigned: [] })
  })

  it('refuses an answer it does not know', async () => {
    expect((await send(await pageOf(A), 'delete')).status).toBe(400)
  })
})

describe('what counts as another customer', () => {
  it.each([
    ['adding one', null, B],
    ['removing one', A, null],
    ['another spelling', A, 'Khách hàng a'],
  ])('asks about %s', async (_case, from, to) => {
    await pageOf(from)
    const response = await putMeta(metaOf(to))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'customer_change_required', customer: { from, to } } })
    webhookFirst()
    await committed(await putMeta(metaOf(to), 'rename'))
    expect([await customerInCatalog(), await kept()]).toEqual([to, EVERYTHING])
  })

  it.each([['rename'], ['transfer'], [undefined]])('ignores %s when the customer stays', async (customerChange) => {
    await pageOf(A)
    await committed(await putMeta(metaOf(A, 'Tên mới'), customerChange))
    expect([await kept(), await noted()]).toEqual([EVERYTHING, []])
  })

  it('goes by the catalog when the page.json of now is broken', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const old = await pageOf(A)
    await content.push('Hỏng', { [SLUG]: { meta: '{' } })
    await reconcile()
    expect(await (await restore(old)).json()).toMatchObject({ error: { customer: { from: A, to: B } } })
    await committed(await restore(old, 'rename'))
    expect([await customerInCatalog(), await kept()]).toEqual([B, EVERYTHING])
  })

  it('never asks about a new page', async () => {
    await committed(await publish(metaOf(B), undefined, null))
    expect(await customerInCatalog()).toBe(B)
  })

  it.each([['rename'], [undefined]])(
    'resets a slug that is made again, whatever the request says (%s)',
    async (answer) => {
      await pageOf(A)
      await content.push('Xoá', { [SLUG]: null })
      await committed(await publish(metaOf(A), answer, null))
      expect([await customerInCatalog(), await kept()]).toEqual([A, NOTHING])
    },
  )

  it('keeps the promise of a transfer when the catalog names the new customer already', async () => {
    await content.push('Trang', { [SLUG]: { meta: metaOf(B) } })
    await reconcile()
    await saveAccessAndData()
    // A push that the catalog has not seen yet gives the page back to A.
    await content.push('Đẩy', { [SLUG]: { meta: metaOf(A), site: 'đẩy' } })
    await committed(await putMeta(metaOf(B), 'transfer'), 'done')
    expect(await kept()).toEqual(NOTHING)
  })

  it('resets a page that a push gave to somebody else when the owner then corrects that name', async () => {
    await content.push('Trang', { [SLUG]: { meta: metaOf(B) } })
    await reconcile()
    await saveAccessAndData()
    // B → A by push, unseen by the catalog; then A is "corrected" to B. The push still changed hands.
    await content.push('Đẩy', { [SLUG]: { meta: metaOf(A), site: 'đẩy' } })
    await committed(await putMeta(metaOf(B), 'rename'), 'done')
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([B, NOTHING, []])
  })

  it('keeps the page when the name in the catalog is a correction of the hub that is not recorded yet', async () => {
    await pageOf(A)
    // A → B corrected, but neither the customer nor the version reached the catalog; then B → C corrected.
    loseRecord()
    await changeCustomer(B, 'rename')
    expect(await customerInCatalog()).toBe(A)
    vi.restoreAllMocks()
    await committed(await putMeta(metaOf('Khách hàng C'), 'rename'))
    expect([await customerInCatalog(), await kept()]).toEqual(['Khách hàng C', EVERYTHING])
  })

  it.each(['rename', 'transfer'] as const)('leaves a page that was taken down as it is after a %s', async (answer) => {
    await pageOf(A, 'gone')
    await committed(await putMeta(metaOf(B), answer), answer === 'rename' ? undefined : 'done')
    const whatStays = answer === 'rename' ? EVERYTHING : NOTHING
    expect(await kept()).toEqual({ ...whatStays, visibility: 'gone' })
  })
})

/** What stays after each answer of the owner. */
const OWNER_ANSWERS: [CustomerChange, typeof EVERYTHING][] = [
  ['rename', EVERYTHING],
  ['transfer', NOTHING],
]

describe('a webhook that is faster than the hub, or the only one to write', () => {
  it.each(OWNER_ANSWERS)('does the same for a %s when it comes first', async (answer, whatStays) => {
    await pageOf(A)
    webhookFirst()
    await committed(await putMeta(metaOf(B), answer))
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([B, whatStays, []])
  })

  it.each(OWNER_ANSWERS)('writes the customer of a %s before it reads GitHub again', async (answer, whatStays) => {
    await pageOf(A)
    loseRecord()
    await committed(await putMeta(metaOf(B), answer), answer === 'rename' ? undefined : 'done')
    // The old customer's password, links and cookies stop at once, not when the webhook or the cron comes.
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([B, whatStays, []])

    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual([B, whatStays])
  })

  it('tries the write of another customer twice', async () => {
    await pageOf(A)
    loseRecord()
    expect(await changeCustomer(B, 'transfer', 1)).toEqual({ commit: content.headSha, accessReset: 'done' })
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
  })

  it('resets with the version when the customer could not be written', async () => {
    await pageOf(A)
    expect(await changeCustomer(B, 'transfer')).toEqual({ commit: content.headSha, accessReset: 'done' })
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
  })

  it('says that the reset is still to come when nothing could be written, and the webhook does it', async () => {
    await pageOf(A)
    loseRecord()
    expect(await changeCustomer(B, 'transfer')).toEqual({ commit: content.headSha, accessReset: 'pending' })
    expect([await customerInCatalog(), await kept()]).toEqual([A, EVERYTHING])

    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [SLUG] })
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
  })

  it('keeps a corrected name that nothing could write, by its note', async () => {
    await pageOf(A)
    loseRecord()
    expect(await changeCustomer(B, 'rename')).toEqual({ commit: content.headSha })
    expect((await noted()).length).toBe(1)

    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([B, EVERYTHING, []])
  })

  it('keeps everything when the name is recorded while the webhook is at work', async () => {
    await pageOf(A)
    loseRecord()
    const { commit } = await changeCustomer(B, 'rename')
    // The run has read the old name; before it writes, the hub does.
    const { readPageJson } = content.repo
    vi.spyOn(content.repo, 'readPageJson').mockImplementationOnce(async (...args) => {
      const meta = PageMetaSchema.parse(metaOf(B))
      await recordHubCommit(
        db,
        { slug: SLUG, commit, treeSha: treeOf(), message: 'm', meta, created: false },
        Date.now(),
      )
      return readPageJson(...args)
    })
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual([B, EVERYTHING])
  })

  it.each([
    ['names another customer', 'Khách hàng C', 0],
    ['comes after the note expired', B, RENAME_NOTE_MS],
  ])('resets a page when the change %s', async (_case, pushed, later) => {
    await pageOf(A)
    loseRecord()
    await changeCustomer(B, 'rename')
    await content.push('Đẩy', { [SLUG]: { meta: metaOf(pushed), site: 'mới' } })
    expect(await reconcile(Date.now() + later)).toMatchObject({ reassigned: [SLUG] })
    expect([await customerInCatalog(), await kept()]).toEqual([pushed, NOTHING])
  })

  it('uses a note for one change only', async () => {
    await pageOf(A)
    loseRecord()
    await changeCustomer(B, 'rename')
    await reconcile()
    for (const customer of [A, B]) {
      await content.push('Đẩy', { [SLUG]: { meta: metaOf(customer) } })
      expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
    }
  })
})

describe('a run that read HEAD before a commit of the hub', () => {
  /** Makes the hub commit while the run is between reading HEAD and writing the catalog. */
  function between(commitOfHub: () => Promise<Response>, at: 'readPageJson' | 'listPageDirs' = 'readPageJson') {
    const original = content.repo[at].bind(content.repo)
    vi.spyOn(content.repo, at).mockImplementationOnce(async (...args: [string, string]) => {
      await committed(await commitOfHub())
      return (original as (...a: [string, string]) => Promise<never>)(...args)
    })
  }

  it.each(OWNER_ANSWERS)('does not write the older customer back after a %s', async (answer, whatStays) => {
    await pageOf(A)
    // A push the run is about, then the owner's change on top of it.
    await content.push('Sửa nội dung', { [SLUG]: { meta: metaOf(A), site: 'đẩy' } })
    between(() => putMeta(metaOf(B), answer))

    expect(await reconcile()).toMatchObject({ reassigned: [] })

    expect([await customerInCatalog(), await kept()]).toEqual([B, whatStays])
    // The owner sets the access again; the next run must not take it away.
    await db.update(pageAccess).set({ visibility: 'public' }).where(eq(pageAccess.slug, SLUG))
    expect(await reconcile()).toMatchObject({ updated: [], reassigned: [] })
    expect((await kept()).visibility).toBe('public')
  })

  it('does not remove a page that the hub made again under the same slug', async () => {
    await pageOf(A)
    await content.push('Xoá', { [SLUG]: null })
    between(() => publish(metaOf(B), undefined, null), 'listPageDirs')

    expect(await reconcile()).toMatchObject({ removed: [] })

    const access = await db.select().from(pageAccess).where(eq(pageAccess.slug, SLUG))
    expect([await customerInCatalog(), access[0]?.credVersion]).toEqual([B, 4])
    expect(await reconcile()).toMatchObject({ removed: [], updated: [] })
    expect(await customerInCatalog()).toBe(B)
  })
})

describe('the note of a corrected name when the commit fails', () => {
  it.each([
    ['GitHub refuses it', () => vi.spyOn(content.pageRepo, 'moveMain').mockResolvedValue(false), 'commit_refused'],
    ['GitHub is busy', () => content.failNext(403, { on: 'PATCH', headers: { 'retry-after': '9' } }), 'github_busy'],
    [
      'the page changes meanwhile',
      () => content.beforeRefUpdate(() => content.push('Chen', { [SLUG]: { meta: metaOf(A), site: 'mới' } })),
      'page_changed',
    ],
  ])('goes when %s', async (_case, fail, code) => {
    silenceErrors()
    await pageOf(A)
    fail()
    expect(await (await putMeta(metaOf(B), 'rename')).json()).toMatchObject({ error: { code } })
    expect(await noted()).toEqual([])
    // A later push of the same names is another customer, as ever.
    content.beforeRefUpdate(undefined)
    await content.push('Đẩy', { [SLUG]: { meta: metaOf(B), site: 'đẩy' } })
    expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
  })

  it('stays while nobody knows the result, but not when the owner then gives the page away', async () => {
    silenceErrors()
    await pageOf(A)
    const before = Date.now()
    content.failNext(500, { on: 'PATCH' })
    expect((await putMeta(metaOf(B), 'rename')).status).toBe(502)
    const [note] = await noted()
    expect(JSON.parse(note?.value ?? '')).toEqual({ from: A, to: B, attempt: expect.stringMatching(/^[0-9a-f]{40}$/) })
    const expires = note?.expiresAt?.getTime() ?? 0
    expect(expires).toBeGreaterThanOrEqual(before + RENAME_NOTE_MS)
    expect(expires).toBeLessThanOrEqual(Date.now() + RENAME_NOTE_MS)

    // The owner gives the page away instead, and nothing of that reaches the catalog: the note must not save it.
    loseRecord()
    await changeCustomer(B, 'transfer')
    await reconcile()
    expect(await kept()).toEqual(NOTHING)
  })

  it('goes with the page when a push gives the page to somebody else or removes it', async () => {
    silenceErrors()
    await pageOf(A)
    content.failNext(500, { on: 'PATCH' })
    expect((await putMeta(metaOf(B), 'rename')).status).toBe(502)
    await content.push('Đẩy', { [SLUG]: { meta: metaOf('Khách hàng C'), site: 'đẩy' } })
    expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
    expect(await noted()).toEqual([])
    // A → B later, by push: another customer, not the correction that was never made.
    for (const customer of [A, B]) {
      await content.push('Đẩy', { [SLUG]: { meta: metaOf(customer) } })
      expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
    }
  })
})

describe('two requests at the same time', () => {
  it('keep the note of the one that moved main', async () => {
    await pageOf(A)
    // Just before this request moves main, another one corrects the name to B' and gets there first. Nothing of the
    // other one reaches the catalog: only its note tells the webhook what happened.
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      expect(await changeCustomer("Khách hàng B'", 'rename', 3)).toEqual({ commit: content.headSha })
    })
    await expect(changeCustomer(B, 'rename', 0)).rejects.toMatchObject({ code: 'customer_change_required' })
    expect((await noted()).map((note) => JSON.parse(note.value).to)).toEqual(["Khách hàng B'"])
    expect(await reconcile()).toMatchObject({ reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual(["Khách hàng B'", EVERYTHING])
  })

  it('never write an older commit over a newer one', async () => {
    await pageOf(A)
    const { pageFolder } = content.pageRepo
    // The first request moved main; before it records its version, the owner corrects the name on top of it.
    vi.spyOn(content.pageRepo, 'pageFolder')
      .mockImplementationOnce(pageFolder)
      .mockImplementationOnce(async (...args) => {
        await committed(await putMeta(metaOf(B), 'rename'))
        return pageFolder(...args)
      })
    expect((await putMeta(metaOf(A, 'Tên mới'))).status).toBe(200)
    expect([await customerInCatalog(), await kept()]).toEqual([B, EVERYTHING])
  })
})

describe('the names the owner answered for', () => {
  it('asks again when the hub finds other names than the ones shown', async () => {
    const old = await pageOf(A)
    const head = content.headSha
    const shown = { from: 'Khách hàng C', to: B }
    const response = await app.send('POST', `/api/pages/${SLUG}/restore`, {
      commit: old,
      customerChange: 'transfer',
      customer: shown,
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { customer: { from: A, to: B } } })
    expect([content.headSha, await kept()]).toEqual([head, EVERYTHING])
    const answer = { commit: old, customerChange: 'transfer', customer: { from: A, to: B } }
    await committed(await app.send('POST', `/api/pages/${SLUG}/restore`, answer), 'done')
  })

  it('asks again when a commit rebuilt on a newer main finds other names', async () => {
    silenceErrors()
    const old = await pageOf(A)
    content.beforeRefUpdate(() => content.push('Chen', { [SLUG]: { meta: metaOf('Khách hàng C'), site: 'mới' } }))
    const response = await restore(old, 'rename')
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { customer: { from: 'Khách hàng C', to: B } } })
    expect(await noted()).toEqual([])
  })
})
