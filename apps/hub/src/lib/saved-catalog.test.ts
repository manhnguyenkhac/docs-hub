import type { CatalogPage } from '@docs-hub/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetSavedCatalog, withSavedCopy } from './saved-catalog'

const PAGE: CatalogPage = {
  slug: 'cai-dat',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: null,
  status: 'active',
  summary: null,
  tags: ['mẫu'],
  appliesTo: null,
  verifiedAt: null,
  searchText: 'cai dat may chu',
  visibility: 'gone',
  deployStatus: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
}

let stored: Response | undefined
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

beforeEach(() => {
  stored = undefined
  vi.stubGlobal('caches', {
    open: async () => ({
      put: async (_key: string, response: Response) => {
        stored = response
      },
    }),
    match: async () => stored?.clone(),
    delete: async () => {
      stored = undefined
      return true
    },
  })
})

afterEach(() => vi.unstubAllGlobals())

it('answers with the saved copy and its time when there is no network', async () => {
  await withSavedCopy(async () => ({ pages: [PAGE] }))
  await vi.waitFor(() => expect(stored).toBeDefined())

  const catalog = await withSavedCopy(offline)

  expect(catalog.pages).toEqual([PAGE])
  expect(catalog.savedAt).toBeGreaterThan(0)
})

it('has no copy when the saved one has the shape of another version of the hub', async () => {
  stored = Response.json({ pages: [{ ...PAGE, tags: undefined }] })
  await expect(withSavedCopy(offline)).rejects.toThrow('Failed to fetch')
})

it('keeps the answer of the server, even an error, over the copy', async () => {
  stored = Response.json({ pages: [PAGE] })
  await expect(withSavedCopy(() => Promise.reject(new Error('500')))).rejects.toThrow('500')
})

it('forgets the copy', async () => {
  stored = Response.json({ pages: [PAGE] })
  await forgetSavedCatalog()
  await expect(withSavedCopy(offline)).rejects.toThrow('Failed to fetch')
})
