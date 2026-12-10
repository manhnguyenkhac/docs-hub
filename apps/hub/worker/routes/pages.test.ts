import { env, exports } from 'cloudflare:workers'
import { createDb, pageAccess, pages, pageVersions, user, verification } from '@docs-hub/db'
import type { CatalogResponse } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type CookieJar, type Handler, signIn, TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { createFakeGitHubOAuth, type FakeGitHubOAuth } from '../test/fake-github-oauth.ts'

const db = createDb(env.DB)
const owner = { id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu', avatar_url: 'https://avatars.test/u/1001' }
const worker: Handler = (request) => exports.default.fetch(request)

let github: FakeGitHubOAuth
let jar: CookieJar

beforeEach(async () => {
  await db.batch([
    db.delete(user),
    db.delete(verification),
    db.delete(pages),
    db.delete(pageVersions),
    db.delete(pageAccess),
  ])
  github = createFakeGitHubOAuth({ clientId: 'Iv-test-client', clientSecret: 'test-client-secret' })
  vi.stubGlobal('fetch', github.fetch)
  jar = (await signIn(worker, github.issueCode(owner))).jar
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function getPages(query = '', cookies: CookieJar | null = jar): Promise<Response> {
  const headers = new Headers()
  if (cookies) headers.set('Cookie', cookies.header())
  return worker(new Request(`${TEST_HUB_ORIGIN}/api/pages${query}`, { headers }))
}

async function catalog(query = ''): Promise<CatalogResponse> {
  const response = await getPages(query)
  expect(response.status).toBe(200)
  return (await response.json()) as CatalogResponse
}

const slugs = (body: CatalogResponse) => body.pages.map((page) => page.slug)

/** Invented catalog: two projects, one customer, every status. */
async function seed(): Promise<void> {
  const at = (day: number) => new Date(Date.UTC(2026, 11, day))
  const [live] = await db
    .insert(pageVersions)
    .values({ slug: 'cai-dat', commitSha: 'a'.repeat(40), source: 'push', deployStatus: 'live' })
    .returning({ id: pageVersions.id })
  await db.insert(pages).values([
    {
      slug: 'cai-dat',
      title: 'Cài đặt máy chủ',
      type: 'runbook',
      project: 'Dự án A',
      customer: 'Khách hàng B',
      status: 'active',
      summary: 'Hướng dẫn từng bước',
      tags: ['Đồng bộ'],
      appliesTo: 'Phiên bản 2',
      verifiedAt: '2026-11-30',
      searchText: 'cai dat may chu huong dan tung buoc du an a khach hang b phien ban 2 dong bo cai-dat',
      currentVersionId: live?.id,
      updatedAt: at(3),
    },
    {
      slug: 'so-tay',
      title: 'Sổ tay',
      type: 'handbook',
      project: 'Cá nhân',
      status: 'active',
      searchText: 'so tay ca nhan so-tay',
      updatedAt: at(5),
    },
    {
      slug: 'nhap',
      title: 'Bản nháp',
      type: 'note',
      project: 'Dự án A',
      status: 'draft',
      searchText: 'ban nhap du an a nhap',
      updatedAt: at(1),
    },
    {
      slug: 'cu',
      title: 'Tài liệu cũ',
      type: 'runbook',
      project: 'Dự án A',
      customer: 'Khách hàng B',
      status: 'archived',
      searchText: 'tai lieu cu du an a khach hang b cu',
      updatedAt: at(2),
    },
  ])
  await db.insert(pageAccess).values({ slug: 'so-tay', visibility: 'public' })
}

describe('GET /api/pages', () => {
  it('needs the owner session', async () => {
    await seed()
    const response = await getPages('', null)
    expect(response.status).toBe(401)
  })

  it('lists every page, most recently updated first, with access and deploy state', async () => {
    await seed()
    const response = await getPages()

    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as CatalogResponse
    expect(slugs(body)).toEqual(['so-tay', 'cai-dat', 'cu', 'nhap'])
    expect(body.pages[1]).toEqual({
      slug: 'cai-dat',
      title: 'Cài đặt máy chủ',
      type: 'runbook',
      project: 'Dự án A',
      customer: 'Khách hàng B',
      status: 'active',
      summary: 'Hướng dẫn từng bước',
      tags: ['Đồng bộ'],
      appliesTo: 'Phiên bản 2',
      verifiedAt: '2026-11-30',
      searchText: 'cai dat may chu huong dan tung buoc du an a khach hang b phien ban 2 dong bo cai-dat',
      visibility: 'private',
      deployStatus: 'live',
      updatedAt: '2026-12-03T00:00:00.000Z',
    })
    expect(body.pages[0]).toMatchObject({
      customer: null,
      summary: null,
      tags: [],
      verifiedAt: null,
      visibility: 'public',
      deployStatus: null,
    })
  })

  it.each(['pending', 'failed'] as const)('shows a current version that is %s', async (deployStatus) => {
    const [version] = await db
      .insert(pageVersions)
      .values({ slug: 'moi', commitSha: 'b'.repeat(40), source: 'hub', deployStatus })
      .returning({ id: pageVersions.id })
    await db.insert(pages).values({
      slug: 'moi',
      title: 'Trang mới',
      type: 'note',
      project: 'Dự án A',
      status: 'active',
      currentVersionId: version?.id,
    })
    expect((await catalog()).pages[0]).toMatchObject({ slug: 'moi', deployStatus })
  })

  it('never returns password fields or cred_version', async () => {
    await seed()
    await db.insert(pageAccess).values({
      slug: 'cai-dat',
      visibility: 'password',
      passwordHash: 'hash-must-not-leak',
      passwordSalt: 'salt-must-not-leak',
      credVersion: 7,
    })

    const text = await (await getPages()).text()
    const body = JSON.parse(text) as CatalogResponse

    expect(text).not.toContain('hash-must-not-leak')
    expect(text).not.toContain('salt-must-not-leak')
    expect(text).not.toMatch(/password_?hash|password_?salt|cred_?version/i)
    const contract = [
      'slug',
      'title',
      'type',
      'project',
      'customer',
      'status',
      'summary',
      'tags',
      'appliesTo',
      'verifiedAt',
      'searchText',
      'visibility',
      'deployStatus',
      'updatedAt',
    ].sort()
    for (const page of body.pages) expect(Object.keys(page).sort()).toEqual(contract)
    expect(body.pages.find((page) => page.slug === 'cai-dat')?.visibility).toBe('password')
  })

  it('answers an empty list when the catalog is empty', async () => {
    expect(await catalog()).toEqual({ pages: [] })
  })

  it.each([
    ['?project=D%E1%BB%B1%20%C3%A1n%20A', ['cai-dat', 'cu', 'nhap']],
    ['?type=runbook', ['cai-dat', 'cu']],
    ['?status=active', ['so-tay', 'cai-dat']],
    ['?project=D%E1%BB%B1%20%C3%A1n%20A&type=runbook&status=archived', ['cu']],
    ['?project=Kh%C3%B4ng%20c%C3%B3', []],
    ['?q=cai&sort=title', ['so-tay', 'cai-dat', 'cu', 'nhap']],
    ['?customer=Kh%C3%A1ch%20h%C3%A0ng%20B', ['so-tay', 'cai-dat', 'cu', 'nhap']],
  ])('filters %s', async (query, expected) => {
    await seed()
    expect(slugs(await catalog(query))).toEqual(expected)
  })

  it.each([
    ['an unknown type', '?type=slides'],
    ['an unknown status', '?status=deleted'],
    ['an empty project', '?project='],
    ['a blank project', '?project=%20%20'],
    ['a project over 100 characters', `?project=${'a'.repeat(101)}`],
  ])('refuses %s with 400', async (_case, query) => {
    const response = await getPages(query)
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('bad_request')
  })

  it('refuses methods other than GET', async () => {
    const response = await worker(
      new Request(`${TEST_HUB_ORIGIN}/api/pages`, {
        method: 'POST',
        headers: { Cookie: jar.header(), Origin: TEST_HUB_ORIGIN },
      }),
    )
    expect(response.status).toBe(404)
  })
})
