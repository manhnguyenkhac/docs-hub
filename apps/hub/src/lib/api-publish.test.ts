import type { CatalogPage, PageMeta } from '@docs-hub/shared'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, pagesQuery } from './api'
import { accessQuery } from './api-access'
import { fetchPageMeta, showMetaInCatalog, updatePageMeta } from './api-publish'
import { snapshotsQuery } from './api-snapshots'
import { restoreVersion, versionsQuery } from './api-versions'

afterEach(() => vi.unstubAllGlobals())

const META: PageMeta = {
  title: 'Tên mới',
  type: 'note',
  project: 'Dự án A',
  status: 'active',
  tags: [],
  entry: 'index.html',
  spa: false,
  sync: false,
}
const page = (title: string): CatalogPage => ({
  slug: 'thu',
  title,
  type: 'note',
  project: 'Dự án A',
  customer: null,
  status: 'active',
  summary: null,
  tags: [],
  appliesTo: null,
  verifiedAt: null,
  searchText: 'thu',
  visibility: 'private',
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
})

it('shows saved metadata at once and never goes back to a catalog asked for before the save', async () => {
  // Each request of the catalog is answered by the test.
  const answers: ((title: string) => void)[] = []
  vi.stubGlobal('fetch', (path: string) => {
    if (path !== '/api/pages') return Promise.resolve(Response.json({ slug: 'thu' }))
    return new Promise<Response>((resolve) => {
      answers.push((title) => resolve(Response.json({ pages: [page(title)] })))
    })
  })
  const client = new QueryClient()
  client.setQueryData(pagesQuery.queryKey, { pages: [page('Tên cũ')] })
  client.setQueryData(accessQuery('thu').queryKey, { slug: 'cu' } as never)
  const titles: (string | undefined)[] = []
  const title = () => client.getQueryData(pagesQuery.queryKey)?.pages[0]?.title
  const unsubscribe = new QueryObserver(client, pagesQuery).subscribe(() => titles.push(title()))
  const unsubscribeAccess = new QueryObserver(client, accessQuery('thu')).subscribe(() => {})

  // The screen got the focus again: a request is on its way when the owner saves.
  void client.invalidateQueries({ queryKey: pagesQuery.queryKey, exact: true })
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  titles.length = 0
  showMetaInCatalog(client, 'thu', META)
  expect(title()).toBe('Tên mới')
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[0]?.('Tên cũ')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(title()).toBe('Tên mới')
  // What the hub has now is the truth, also about what the screen cannot know.
  answers[1]?.('Tên mới, theo hub')
  await vi.waitFor(() => expect(title()).toBe('Tên mới, theo hub'))
  expect(titles).not.toContain('Tên cũ')
  await vi.waitFor(() => expect(client.getQueryData(accessQuery('thu').queryKey)?.slug).toBe('thu'))
  unsubscribe()
  unsubscribeAccess()
  client.clear()
})

it('says when a change of page.json may have been saved although the request failed', async () => {
  const answer = (make: () => Response | Promise<never>) => vi.stubGlobal('fetch', async () => make())
  const refused = (status: number, code: string) => () => Response.json({ error: { code } }, { status })
  const lost = () => Promise.reject(new TypeError('Failed to fetch'))
  for (const make of [refused(502, 'github_error'), lost, () => new Response('<html>', { status: 200 })]) {
    answer(make)
    await expect(updatePageMeta('thu', META, 'tree')).rejects.toMatchObject({ code: 'commit_unknown' })
  }
  answer(refused(409, 'page_changed'))
  await expect(updatePageMeta('thu', META, 'tree')).rejects.toMatchObject({ code: 'page_changed', status: 409 })

  // Reading changes nothing: the same answers stay ordinary errors there.
  answer(refused(502, 'github_error'))
  await expect(fetchPageMeta('thu')).rejects.toMatchObject({ code: 'github_error', status: 502 })
  answer(lost)
  await expect(fetchPageMeta('thu')).rejects.toThrow(TypeError)
})

it('loads the versions of the page again: the one the owner just made is missing from the list', () => {
  const client = new QueryClient()
  for (const slug of ['thu', 'khac']) client.setQueryData(versionsQuery(slug).queryKey, { pages: [], pageParams: [] })
  showMetaInCatalog(client, 'thu', META)
  const isStale = (slug: string) => client.getQueryState(versionsQuery(slug).queryKey)?.isInvalidated
  expect(isStale('thu')).toBe(true)
  expect(isStale('khac')).toBe(false)
  client.clear()
})

it('sends what another customer means and reads both names from the refusal', async () => {
  const bodies: unknown[] = []
  const customer = { from: 'Khách hàng B', to: null }
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return Response.json({ error: { code: 'customer_change_required', message: 'x', customer } }, { status: 409 })
  })
  await expect(updatePageMeta('thu', META, 'tree')).rejects.toMatchObject({
    code: 'customer_change_required',
    status: 409,
    customer,
  })
  await expect(updatePageMeta('thu', META, 'tree', 'rename')).rejects.toBeInstanceOf(ApiError)
  await expect(restoreVersion('thu', 'c'.repeat(40), 'transfer')).rejects.toMatchObject({ customer })
  await expect(restoreVersion('thu', 'c'.repeat(40))).rejects.toMatchObject({ customer })
  // The names the answer is for go with it, never without one.
  await expect(updatePageMeta('thu', META, 'tree', 'rename', customer)).rejects.toBeInstanceOf(ApiError)
  await expect(updatePageMeta('thu', META, 'tree', null, customer)).rejects.toBeInstanceOf(ApiError)
  await expect(restoreVersion('thu', 'c'.repeat(40), 'transfer', customer)).rejects.toBeInstanceOf(ApiError)
  await expect(restoreVersion('thu', 'c'.repeat(40), null, customer)).rejects.toBeInstanceOf(ApiError)
  expect(bodies).toEqual([
    { meta: META, baseTree: 'tree' },
    { meta: META, baseTree: 'tree', customerChange: 'rename' },
    { commit: 'c'.repeat(40), customerChange: 'transfer' },
    { commit: 'c'.repeat(40) },
    { meta: META, baseTree: 'tree', customerChange: 'rename', customer },
    { meta: META, baseTree: 'tree' },
    { commit: 'c'.repeat(40), customerChange: 'transfer', customer },
    { commit: 'c'.repeat(40) },
  ])
})

it('sends the names the copies are deleted for and reads them from the refusal', async () => {
  const exclusions = ['localStorage:pin']
  const bodies: unknown[] = []
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return Response.json({ error: { code: 'copies_deletion_required', message: 'x', exclusions } }, { status: 409 })
  })
  const commit = 'c'.repeat(40)
  await expect(restoreVersion('thu', commit)).rejects.toMatchObject({ exclusions, customer: null })
  await expect(restoreVersion('thu', commit, null, null, exclusions)).rejects.toBeInstanceOf(ApiError)
  await expect(updatePageMeta('thu', META, 'tree')).rejects.toMatchObject({ exclusions, customer: null })
  await expect(updatePageMeta('thu', META, 'tree', null, null, exclusions)).rejects.toBeInstanceOf(ApiError)
  expect(bodies).toEqual([
    { commit },
    { commit, deleteCopiesFor: exclusions },
    { meta: META, baseTree: 'tree' },
    { meta: META, baseTree: 'tree', deleteCopiesFor: exclusions },
  ])
})

it('passes on what the hub says about the access of a page that changed hands', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ commit: 'c'.repeat(40), accessReset: 'pending' }))
  await expect(updatePageMeta('thu', META, 'tree', 'transfer')).resolves.toEqual({
    commit: 'c'.repeat(40),
    accessReset: 'pending',
  })
  await expect(restoreVersion('thu', 'c'.repeat(40), 'transfer')).resolves.toMatchObject({ accessReset: 'pending' })
})

it('keeps the access of a page whose customer name was only corrected', () => {
  const queryClient = new QueryClient()
  const linked = { ...page('Tên cũ'), customer: 'Khách hàng B', visibility: 'link' as const }
  const show = (change: 'rename' | 'transfer') => {
    queryClient.setQueryData(pagesQuery.queryKey, { pages: [linked] })
    showMetaInCatalog(queryClient, 'thu', { ...META, customer: 'Khách hàng C' }, change)
    return queryClient.getQueryData(pagesQuery.queryKey)?.pages[0]?.visibility
  }
  expect(show('rename')).toBe('link')
  expect(show('transfer')).toBe('private')
})

it('loads the saved app data of the page again: page.json may have turned sync on or off', () => {
  const client = new QueryClient()
  for (const slug of ['thu', 'khac']) client.setQueryData(snapshotsQuery(slug).queryKey, { sync: false, snapshots: [] })
  showMetaInCatalog(client, 'thu', { ...META, sync: true })
  const isStale = (slug: string) => client.getQueryState(snapshotsQuery(slug).queryKey)?.isInvalidated
  expect(isStale('thu')).toBe(true)
  expect(isStale('khac')).toBe(false)
  client.clear()
})
