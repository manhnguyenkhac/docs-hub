import { env } from 'cloudflare:workers'
import { type AccessKind, accessLog, createDb, pages, user } from '@docs-hub/db'
import {
  ACCESS_LOG_PAGE_SIZE,
  type AccessLogResponse,
  AccessLogResponseSchema,
  DENIED_ROWS_PER_MINUTE,
  VISIT_MERGE_MINUTES,
} from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_DENIED_PER_MINUTE, VISIT_WINDOW_MS } from '../../../gate/src/server/access-log.ts'
import { accessLogStatement } from '../lib/access-log.ts'
import type { CookieJar } from '../test/auth-flow.ts'
import { callHub, errorCode, issueToken, seedPage, signInOwner } from '../test/hub-client.ts'

const db = createDb(env.DB)
const DAY_MS = 24 * 60 * 60 * 1000
const IP_HASH = 'ab'.repeat(32)

let owner: CookieJar
beforeEach(async () => {
  await db.batch([db.delete(user), db.delete(pages), db.delete(accessLog)])
  owner = await signInOwner()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

type Row = Partial<typeof accessLog.$inferInsert>
/** Rows are written in the given order, so their ids go up. D1 takes 100 values per statement. */
async function addRows(rows: Row[]): Promise<void> {
  const full = rows.map((row) => ({
    slug: 'cai-dat',
    kind: 'owner' as AccessKind,
    path: '/',
    ipHash: IP_HASH,
    at: new Date(),
    ...row,
  }))
  for (let start = 0; start < full.length; start += 20) {
    await db.insert(accessLog).values(full.slice(start, start + 20))
  }
}

async function read(query = ''): Promise<AccessLogResponse> {
  const response = await callHub(`/api/access-log${query}`, { jar: owner })
  expect(response.status).toBe(200)
  return AccessLogResponseSchema.parse(await response.json())
}
const pathsOf = ({ entries }: AccessLogResponse) => entries.map(({ path }) => path)

describe('GET /api/access-log', () => {
  it('lists every page newest first, with the title of those in the catalog', async () => {
    await seedPage(db, 'cai-dat', { title: 'Cài đặt máy chủ' })
    const at = Date.now() - DAY_MS
    await addRows([
      { path: '/moi', kind: 'link', at: new Date(at + 2000) },
      { path: '/cu', slug: 'da-xoa', kind: 'denied', at: new Date(at) },
      { path: '/giua', kind: 'password', at: new Date(at + 1000) },
    ])
    const { entries, next } = await read()
    expect(entries).toMatchObject([
      { slug: 'cai-dat', title: 'Cài đặt máy chủ', kind: 'link', path: '/moi', at: new Date(at + 2000).toISOString() },
      { slug: 'cai-dat', title: 'Cài đặt máy chủ', kind: 'password', path: '/giua' },
      { slug: 'da-xoa', title: null, kind: 'denied', path: '/cu' },
    ])
    expect(next).toBeNull()
  })

  it('answers with an empty list before the first visit', async () => {
    expect(await read()).toEqual({ entries: [], next: null })
  })

  it('filters by page, by kind and by both', async () => {
    await addRows([
      { path: '/1' },
      { path: '/2', kind: 'denied' },
      { path: '/3', slug: 'so-tay', kind: 'denied' },
      { path: '/4', slug: 'so-tay', kind: 'link' },
    ])
    expect(pathsOf(await read('?slug=so-tay'))).toEqual(['/4', '/3'])
    expect(pathsOf(await read('?kind=denied'))).toEqual(['/3', '/2'])
    expect(pathsOf(await read('?kind=owner'))).toEqual(['/1'])
    expect(pathsOf(await read('?slug=so-tay&kind=denied'))).toEqual(['/3'])
    expect(pathsOf(await read('?slug=khong-co'))).toEqual([])
  })

  it('leaves out refusals that are due for deletion, only when it lists refusals', async () => {
    await addRows([
      { path: '/qua-han', kind: 'denied', at: new Date(Date.now() - 14 * DAY_MS - 60_000) },
      { path: '/con-han', kind: 'denied', at: new Date(Date.now() - 14 * DAY_MS + 60_000) },
    ])
    expect(pathsOf(await read('?kind=denied'))).toEqual(['/con-han'])
    expect(pathsOf(await read())).toEqual(['/con-han', '/qua-han'])
  })

  it.each(['', '?slug=cai-dat', '?kind=denied', '?slug=cai-dat&kind=denied'])(
    'pages through rows of the same millisecond without a gap or a repeat (%s)',
    async (filter) => {
      const at = new Date(Date.now() - DAY_MS)
      const total = 2 * ACCESS_LOG_PAGE_SIZE + 7
      await addRows([
        { path: '/cu-nhat', kind: 'denied', at: new Date(at.getTime() - 1) },
        ...Array.from({ length: total }, (_, index): Row => ({ path: `/${index}`, kind: 'denied', at })),
      ])
      const sizes: number[] = []
      const seen: string[] = []
      let next: string | null = null
      do {
        const query = new URLSearchParams(filter)
        if (next) query.set('before', next)
        const page = await read(`?${query}`)
        sizes.push(page.entries.length)
        seen.push(...pathsOf(page))
        next = page.next
      } while (next && sizes.length < 10)
      expect(sizes).toEqual([50, 50, 8])
      expect(seen).toEqual([...Array.from({ length: total }, (_, index) => `/${total - 1 - index}`), '/cu-nhat'])
    },
  )

  it('has no next page when the last one is exactly full', async () => {
    await addRows(Array.from({ length: ACCESS_LOG_PAGE_SIZE }, () => ({})))
    const page = await read()
    expect(page.entries).toHaveLength(ACCESS_LOG_PAGE_SIZE)
    expect(page.next).toBeNull()
  })

  it('a visit written while the owner reads on does not move the next page', async () => {
    const at = Date.now() - DAY_MS
    await addRows(Array.from({ length: 51 }, (_, index) => ({ path: `/${index}`, at: new Date(at + index) })))
    const { next } = await read()
    await addRows([{ path: '/moi' }])
    expect(pathsOf(await read(`?before=${next}`))).toEqual(['/0'])
  })

  it('never returns the hash of the network, nor any other column', async () => {
    await addRows([{}, { kind: 'denied' }])
    const response = await callHub('/api/access-log', { jar: owner })
    const text = await response.text()
    expect(text).not.toContain(IP_HASH.slice(0, 8))
    expect(text).not.toMatch(/hash/i)
    const { entries } = JSON.parse(text) as { entries: object[] }
    for (const entry of entries)
      expect(Object.keys(entry).sort()).toEqual(['at', 'id', 'kind', 'path', 'slug', 'title'])
  })

  it.each([
    '?kind=khac',
    '?kind=',
    '?slug=',
    '?slug=Sai_Slug',
    `?slug=${'a'.repeat(29)}`,
    '?before=',
    '?before=abc',
    '?before=1-2-3',
    '?before=-1-2',
    '?before=1.5-2',
    `?before=${'9'.repeat(16)}-1`,
  ])('refuses %s', async (query) => {
    const response = await callHub(`/api/access-log${query}`, { jar: owner })
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe('bad_request')
  })

  it('needs the owner: no session or an API token with every scope gets nothing', async () => {
    await addRows([{ path: '/rieng-tu' }])
    const signedOut = await callHub('/api/access-log')
    expect(signedOut.status).toBe(401)
    expect(await signedOut.text()).not.toContain('/rieng-tu')
    const token = await issueToken(db, ['pages:write', 'deploys:report', 'sync:import', 'backup:read'])
    for (const jar of [undefined, owner]) {
      const refused = await callHub('/api/access-log', { token, jar })
      expect(refused.status).toBe(403)
      expect(await errorCode(refused)).toBe('token_not_allowed')
    }
  })
})

describe('rows read in D1', () => {
  /** 2,000 visits, one a minute, and ten refusals before them, 13 days ago. */
  beforeEach(async () => {
    const start = Date.now() - 13 * DAY_MS
    await addRows([
      ...Array.from({ length: 10 }, (_, index): Row => ({ kind: 'denied', at: new Date(start + index) })),
      ...Array.from({ length: 2000 }, (_, index): Row => ({ at: new Date(start + (index + 1) * 60_000) })),
    ])
  })

  it('stay at about one page without a kind, wherever the page starts', async () => {
    const before = { at: Date.now() - 12.5 * DAY_MS, id: 1 }
    for (const query of [{}, { slug: 'cai-dat' }, { before }, { slug: 'cai-dat', before }]) {
      const { results, meta } = await accessLogStatement(db, query, Date.now()).all()
      expect(results).toHaveLength(ACCESS_LOG_PAGE_SIZE + 1)
      expect(meta.rows_read).toBeLessThan(4 * ACCESS_LOG_PAGE_SIZE)
    }
  })

  it.each([{ kind: 'denied' as const }, { slug: 'cai-dat', kind: 'denied' as const }])(
    'end at the oldest refusal kept when it looks for refusals: %o',
    async (query) => {
      const now = Date.now()
      expect((await accessLogStatement(db, query, now).all()).results).toHaveLength(10)
      // Three days later all rows are older than 14 days: none of them is read, although the visits stay for months.
      const later = await accessLogStatement(db, query, now + 3 * DAY_MS).all()
      expect(later.results).toHaveLength(0)
      expect(later.meta.rows_read).toBeLessThan(10)
    },
  )
})

it('what the hub says about the log is what the gate does', () => {
  expect(VISIT_MERGE_MINUTES * 60_000).toBe(VISIT_WINDOW_MS)
  expect(DENIED_ROWS_PER_MINUTE).toBe(MAX_DENIED_PER_MINUTE)
})
