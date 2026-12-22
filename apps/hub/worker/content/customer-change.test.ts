import { env } from 'cloudflare:workers'
import {
  createDb,
  eq,
  kvCache,
  pageAccess,
  pages,
  pageVersions,
  shareLinks,
  sql,
  syncChunks,
  syncSnapshots,
} from '@docs-hub/db'
import { type CustomerChange, type CustomerNames, gitBlobSha, PageMetaSchema, toBase64 } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RENAME_NOTE_MS } from '../catalog/customer.ts'
import { CONTENT_HEAD_KEY, reconcileCatalog, recordCustomer, recordHubCommit } from '../catalog/reconcile.ts'
import { GitHubApiError } from '../github/errors.ts'
import { type ContentApp, clearContentTables, createContentApp } from '../test/content-app.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { addSnapshot } from '../test/snapshots.ts'
import { hubCommitMessage } from './commit-message.ts'
import { commitPage, type PageChange, pageJsonEntry } from './commit-page.ts'
import type { PageFolder } from './page-repo.ts'

// Another customer name corrects the old one or gives the page to somebody else: what stays and what goes, whatever the
// order in which the hub and the push webhook write the catalog.

const db = createDb(env.DB)
const A = 'Khách hàng A'
const B = 'Khách hàng B'
const C = 'Khách hàng C'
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
/** What stays after each answer of the owner. */
const OWNER_ANSWERS: [CustomerChange, typeof EVERYTHING][] = [
  ['rename', EVERYTHING],
  ['transfer', NOTHING],
]

/** `customer`: the names the owner answered for. */
const putMeta = (meta: object, customerChange?: string, customer?: CustomerNames) =>
  app.send('PUT', `/api/pages/${SLUG}/meta`, { meta, baseTree: treeOf(), customerChange, customer })

async function publish(
  meta: object,
  customerChange?: string,
  baseTree: string | null = treeOf(),
  customer?: CustomerNames,
) {
  const bytes = new Uint8Array(new TextEncoder().encode('bản mới'))
  await app.send('POST', '/api/publish/blobs', { content: toBase64(bytes), encoding: 'base64' })
  const files = [{ path: 'index.html', sha: await gitBlobSha(bytes), size: bytes.length }]
  content.requests.length = 0
  return app.send('POST', '/api/publish/commit', { slug: SLUG, meta, files, baseTree, customerChange, customer })
}

const restore = (commit: string, customerChange?: string, customer?: CustomerNames) =>
  app.send('POST', `/api/pages/${SLUG}/restore`, { commit, customerChange, customer })

type Send = (old: string, customerChange?: string, customer?: CustomerNames) => Promise<Response>

/** Every request that gives the page of customer A to customer B. */
const REQUESTS: [string, Send][] = [
  ['a metadata change', (_old, customerChange, customer) => putMeta(metaOf(B), customerChange, customer)],
  ['a publish', (_old, customerChange, customer) => publish(metaOf(B), customerChange, treeOf(), customer)],
  ['a restore', (old, customerChange, customer) => restore(old, customerChange, customer)],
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

/** The change PUT /meta makes. */
function metaChange(customer: string | null, answer?: CustomerChange): PageChange {
  const meta = PageMetaSchema.parse(metaOf(customer))
  return {
    slug: SLUG,
    meta,
    message: hubCommitMessage('meta', SLUG, meta.title),
    customerChange: answer,
    check() {},
    entries: async () => [pageJsonEntry(SLUG, meta)],
  }
}

/** A D1 on which `write` happens just before the second batch: between the comparison and the write of a run. */
function writingBeforeRunWrites(write: () => Promise<unknown>) {
  let batches = 0
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (++batches === 2) await write()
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
  return commitPage(failingDb(failures), content.pageRepo, metaChange(customer, answer), Date.now())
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

  it('asks again when the names the owner answered for are not the ones it finds', async () => {
    const old = await pageOf(A)
    const response = await send(old, 'transfer', { from: C, to: B })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { customer: { from: A, to: B } } })
    expect([await customerInCatalog(), await kept()]).toEqual([A, EVERYTHING])
    await committed(await send(old, 'transfer', { from: A, to: B }), 'done')
    expect(await kept()).toEqual(NOTHING)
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
      await committed(await publish(metaOf(A), answer, null), 'done')
      expect([await customerInCatalog(), await kept()]).toEqual([A, NOTHING])
    },
  )

  it('resets a slug that is made again before it reads GitHub again', async () => {
    await pageOf(A)
    await content.push('Xoá', { [SLUG]: null })
    loseRecord()
    await committed(await publish(metaOf(A), undefined, null), 'done')
    expect([await customerInCatalog(), await kept()]).toEqual([A, NOTHING])
  })

  it.each(OWNER_ANSWERS)(
    'keeps the word of the owner when another device made the same change meanwhile (%s)',
    async (answer, whatStays) => {
      const old = await pageOf(A)
      // The restore asked about A → B; before the answer, another device corrects A to B.
      await committed(await putMeta(metaOf(B), 'rename'))
      const response = await restore(old, answer, { from: A, to: B })
      await committed(response, answer === 'transfer' ? 'done' : null)
      expect([await customerInCatalog(), await kept()]).toEqual([B, whatStays])
    },
  )

  it('gives the page away when a commit rebuilt on a newer main finds the new customer there already', async () => {
    const old = await pageOf(A)
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      await content.push('Chen', { [SLUG]: { meta: metaOf(B), site: 'chen' } })
    })
    await committed(await restore(old, 'transfer'), 'done')
    expect(await kept()).toEqual(NOTHING)
  })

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

  it('goes with the page when a push removes it', async () => {
    silenceErrors()
    await pageOf(A)
    content.failNext(500, { on: 'PATCH' })
    expect((await putMeta(metaOf(B), 'rename')).status).toBe(502)
    await content.push('Xoá', { [SLUG]: null })
    expect(await reconcile()).toMatchObject({ removed: [SLUG] })
    expect(await noted()).toEqual([])
  })

  it('goes with the page when a push gives the page to somebody else', async () => {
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

describe('notes of earlier attempts', () => {
  it('drops a note of the same names when a retry gets through', async () => {
    silenceErrors()
    await pageOf(A)
    content.failNext(500, { on: 'PATCH' })
    expect((await putMeta(metaOf(B), 'rename')).status).toBe(502)
    await committed(await putMeta(metaOf(B), 'rename'))
    expect(await noted()).toEqual([])
  })

  it('drops every note of the page when the owner gives it away', async () => {
    silenceErrors()
    await pageOf(A)
    // An attempt to correct A to B whose result nobody knows leaves its note.
    content.failNext(500, { on: 'PATCH' })
    expect((await putMeta(metaOf(B), 'rename')).status).toBe(502)
    // A push gives the page to C, unseen by the catalog; the owner gives it from C to B, and nothing reaches the catalog.
    await content.push('Đẩy', { [SLUG]: { meta: metaOf(C), site: 'đẩy' } })
    loseRecord()
    expect(await changeCustomer(B, 'transfer')).toMatchObject({ accessReset: 'pending' })
    expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
    expect(await kept()).toEqual(NOTHING)
  })

  it('follows two corrections of the hub that neither reached the catalog', async () => {
    await pageOf(A)
    loseRecord()
    await changeCustomer(B, 'rename')
    vi.restoreAllMocks()
    loseRecord()
    await changeCustomer(C, 'rename')
    expect(await customerInCatalog()).toBe(A)
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([C, EVERYTHING, []])
  })
})

describe('a run of an older HEAD that writes while the hub changes the customer', () => {
  it.each(OWNER_ANSWERS)('keeps what the owner set up after a %s', async (answer, whatStays) => {
    await pageOf(A)
    // A push whose run is still at work when the owner changes the customer: it writes A just before main moves.
    await content.push('Sửa nội dung', { [SLUG]: { meta: metaOf(A), site: 'đẩy' } })
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      await reconcile()
    })
    await committed(await putMeta(metaOf(B), answer), answer === 'transfer' ? 'done' : null)
    // The owner sets the page up for the new customer: the next run must not take it away.
    await db.update(pageAccess).set({ visibility: 'public' }).where(eq(pageAccess.slug, SLUG))
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept(), await noted()]).toEqual([
      B,
      { ...whatStays, visibility: 'public' },
      [],
    ])
  })

  it('looks at a page again when the hub wrote it between the comparison and the write of a run', async () => {
    await pageOf(A)
    loseRecord()
    const { commit } = await changeCustomer(B, 'rename')
    const seen = (await pageRow())?.updatedAt?.getTime() ?? null
    // The hub's write of the customer comes late: after the run compared the rows, before it writes them.
    const write = { slug: SLUG, names: { from: A, to: B }, seen, reset: false, attempt: commit }
    await reconcileCatalog({
      db: writingBeforeRunWrites(() => recordCustomer(db, write, Date.now())),
      repo: content.repo,
    })
    const [pointer] = await db.select().from(kvCache).where(eq(kvCache.key, CONTENT_HEAD_KEY))
    expect(pointer?.value).not.toBe(content.headSha)

    expect(await reconcile()).toMatchObject({ upToDate: false, updated: [SLUG], reassigned: [] })
    const [row] = await db
      .select({ tree: pageVersions.treeSha })
      .from(pages)
      .innerJoin(pageVersions, eq(pageVersions.id, pages.currentVersionId))
    expect([row?.tree, await kept()]).toEqual([treeOf(), EVERYTHING])
  })

  it('keeps the note of a correction when an older run writes the old name before this run writes', async () => {
    await pageOf(A)
    loseRecord()
    await changeCustomer(B, 'rename')
    const older = () => db.update(pages).set({ customer: A, updatedAt: new Date() }).where(eq(pages.slug, SLUG))
    await reconcileCatalog({ db: writingBeforeRunWrites(older), repo: content.repo })
    expect((await noted()).length).toBe(1)
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual([B, EVERYTHING])
  })

  it('compares a page with HEAD again when only its customer was written and a push brings back the old tree', async () => {
    await pageOf(A)
    loseRecord()
    await committed(await putMeta(metaOf(B), 'transfer'), 'done')
    await db.update(pageAccess).set({ visibility: 'public' }).where(eq(pageAccess.slug, SLUG))
    // A push gives the page back to A with exactly the content the catalog last recorded, before any run saw B.
    await content.push('Hoàn tác', { [SLUG]: { meta: metaOf(A) } })
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [SLUG] })
    expect([await customerInCatalog(), (await kept()).visibility]).toEqual([A, 'private'])
  })
})

describe('a push that gave the page to somebody else before the catalog saw it', () => {
  // The owner then saves with the customer of that push: nothing to ask, but the page still changes hands.
  const pushB = () => content.push('Đẩy', { [SLUG]: { meta: metaOf(B, 'Đẩy từ máy tính'), site: 'đẩy' } })
  /** Runs `then` instead of the first read of GitHub after `main` has moved (a restore reads more before). */
  function onceMoved(then: (read: () => Promise<PageFolder | null>) => Promise<PageFolder | null>) {
    let moved = false
    const { moveMain, pageFolder } = content.pageRepo
    vi.spyOn(content.pageRepo, 'moveMain').mockImplementation(async (commit) => {
      const done = await moveMain(commit)
      moved = done
      return done
    })
    vi.spyOn(content.pageRepo, 'pageFolder').mockImplementation(async (...args) => {
      if (!moved) return pageFolder(...args)
      moved = false
      return then(() => pageFolder(...args))
    })
  }

  it.each(REQUESTS)('resets the page with %s that comes first, and says so', async (_name, send) => {
    const old = await pageOf(A)
    await pushB()
    await committed(await send(old), 'done')
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
    // The late webhook finds nothing to do.
    expect(await reconcile()).toMatchObject({ reassigned: [] })
  })

  it.each(REQUESTS)('leaves the reset to the webhook that comes first, with %s', async (_name, send) => {
    const old = await pageOf(A)
    await pushB()
    onceMoved(async (read) => {
      expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
      return read()
    })
    await committed(await send(old), null)
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
  })

  it.each(REQUESTS)(
    'says the reset is still to come when %s is not recorded, and the cron does it',
    async (_name, send) => {
      const old = await pageOf(A)
      await pushB()
      silenceErrors()
      onceMoved(() => Promise.reject(new Error('lost')))
      await committed(await send(old), 'pending')
      expect([await customerInCatalog(), await kept()]).toEqual([A, EVERYTHING])
      expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
      expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
    },
  )
})

describe('a reset that main will not show to a later run', () => {
  /** GitHub moves `main`, and its answer is lost on the way back. */
  function loseMoveAnswer() {
    silenceErrors()
    const { moveMain } = content.pageRepo
    vi.spyOn(content.pageRepo, 'moveMain').mockImplementation(async (commit) => {
      await moveMain(commit)
      throw new Error('lost')
    })
  }
  const refuseMove = () => {
    silenceErrors()
    vi.spyOn(content.pageRepo, 'moveMain').mockRejectedValueOnce(new GitHubApiError(422, 'Refused'))
  }
  /** Another device corrects A to B, with another title, before the owner's answer arrives. */
  const correctedElsewhere = async () => committed(await putMeta(metaOf(B, 'Sửa ở máy khác'), 'rename'))

  it('resets a slug that is made again before main moves, also when nothing after the move is written', async () => {
    await pageOf(A)
    await content.push('Xoá', { [SLUG]: null })
    const removal = content.headSha
    loseMoveAnswer()
    expect((await publish(metaOf(A), undefined, null)).ok).toBe(false)
    expect(content.headSha).not.toBe(removal)
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual([A, NOTHING])
  })

  it.each(REQUESTS)(
    'gives away a page that main has at the new customer already before main moves, with %s',
    async (_name, send) => {
      const old = await pageOf(A)
      await correctedElsewhere()
      loseMoveAnswer()
      const response = await send(old, 'transfer', { from: A, to: B })
      expect([response.status, await response.json()]).toEqual([
        500,
        { error: { code: 'internal_error', message: 'Internal error', accessReset: 'done' } },
      ])
      expect(await reconcile()).toMatchObject({ reassigned: [] })
      expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
    },
  )

  it('gives away a page that main has at the new customer already when nothing else changes', async () => {
    await pageOf(A)
    await committed(await putMeta(metaOf(B), 'rename'))
    const before = content.headSha
    await committed(await putMeta(metaOf(B), 'transfer', { from: A, to: B }), 'done')
    expect([content.headSha, await kept()]).toEqual([before, NOTHING])
  })

  it('does not give a page away for names that do not end at its customer', async () => {
    await pageOf(B)
    for (const shown of [
      { from: B, to: A },
      { from: A, to: null },
    ]) {
      await committed(await putMeta(metaOf(B), 'transfer', shown))
    }
    expect(await kept()).toEqual(EVERYTHING)
  })

  it('says that the page was given away although GitHub then refused the commit', async () => {
    await pageOf(A)
    await correctedElsewhere()
    refuseMove()
    const response = await putMeta(metaOf(B), 'transfer', { from: A, to: B })
    expect([response.status, await response.json()]).toMatchObject([
      409,
      { error: { code: 'commit_refused', accessReset: 'done' } },
    ])
    expect([await customerInCatalog(), await kept()]).toEqual([B, NOTHING])
  })

  it('resets only what the page that main no longer has left when the commit of a new one is refused', async () => {
    await pageOf(A)
    await content.push('Xoá', { [SLUG]: null })
    refuseMove()
    const response = await publish(metaOf(A), undefined, null)
    const body = (await response.json()) as { error: object }
    expect([response.status, body.error]).toEqual([409, expect.not.objectContaining({ accessReset: 'done' })])
    expect(await kept()).toEqual(NOTHING)
  })

  it('stops before main moves when the reset cannot be written', async () => {
    await pageOf(A)
    await content.push('Xoá', { [SLUG]: null })
    const removal = content.headSha
    silenceErrors()
    const remade = { ...metaChange(A), check() {} }
    await expect(commitPage(failingDb(2), content.pageRepo, remade, Date.now())).rejects.toThrow('D1 is not answering')
    expect([content.headSha, await kept()]).toEqual([removal, EVERYTHING])
  })
})

describe('notes of corrections on the way', () => {
  /** A → B corrected and on `main`, but neither the customer nor the version reached the catalog. */
  async function correctedUnrecorded() {
    await pageOf(A)
    loseRecord()
    await changeCustomer(B, 'rename')
    vi.restoreAllMocks()
    expect(await customerInCatalog()).toBe(A)
  }

  it('keeps the note of a correction on top of the one that a run writes meanwhile', async () => {
    await correctedUnrecorded()
    // The run of A → B writes B while the owner corrects B to C, just before main moves.
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    })
    await committed(await putMeta(metaOf(C), 'rename', { from: B, to: C }))
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual([C, EVERYTHING])
  })

  it('keeps the note of a correction on main when GitHub refuses a transfer on top of it', async () => {
    await correctedUnrecorded()
    silenceErrors()
    vi.spyOn(content.pageRepo, 'moveMain').mockRejectedValueOnce(new GitHubApiError(422, 'Refused'))
    expect((await putMeta(metaOf(C), 'transfer', { from: B, to: C })).status).toBe(409)
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    expect([await customerInCatalog(), await kept()]).toEqual([B, EVERYTHING])
  })

  it('does not let the note of a reset explain a push after the page went back', async () => {
    await pageOf(A)
    // A run that writes A just before main moves for a transfer to B: the hub notes that the reset is done.
    await content.push('Sửa nội dung', { [SLUG]: { meta: metaOf(A), site: 'đẩy' } })
    content.beforeRefUpdate(async () => {
      content.beforeRefUpdate(undefined)
      await reconcile()
    })
    await committed(await putMeta(metaOf(B), 'transfer'), 'done')
    expect(await noted()).toHaveLength(1)
    // A push takes the page back to A before a run saw B; later another push gives it to B.
    await content.push('Trả lại', { [SLUG]: { meta: metaOf(A), site: 'trả lại' } })
    expect(await reconcile()).toMatchObject({ updated: [SLUG], reassigned: [] })
    await db.update(pageAccess).set({ visibility: 'public' }).where(eq(pageAccess.slug, SLUG))
    await content.push('Giao', { [SLUG]: { meta: metaOf(B), site: 'giao' } })
    expect(await reconcile()).toMatchObject({ reassigned: [SLUG] })
    expect((await kept()).visibility).toBe('private')
  })
})

describe('a phone that goes away while main moves', () => {
  it.each([
    ['another customer', B, 'transfer'],
    ['the same customer', A, undefined],
  ] as const)('keeps the Worker alive before the PATCH, with %s', async (_case, customer, answer) => {
    await pageOf(A)
    const order: string[] = []
    const { moveMain } = content.pageRepo
    vi.spyOn(content.pageRepo, 'moveMain').mockImplementation(async (commit) => {
      order.push('PATCH')
      return moveMain(commit)
    })
    const change = { ...metaChange(customer, answer), meta: PageMetaSchema.parse(metaOf(customer, 'Tên mới')) }
    let work: Promise<unknown> | undefined
    const result = await commitPage(db, content.pageRepo, change, Date.now(), (promise) => {
      order.push('keepAlive')
      work = promise
    })
    expect(order).toEqual(['keepAlive', 'PATCH'])
    expect(await work).toEqual(result)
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
