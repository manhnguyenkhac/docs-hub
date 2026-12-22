import type { GitTree } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { compareTrees, displayPath, fileView, isTooLarge, MAX_COMPARE_BYTES } from './files'

const sha = (letter: string) => letter.repeat(40)
const tree = (files: Record<string, string>): GitTree => ({
  sha: sha('0'),
  truncated: false,
  tree: [
    { path: 'site', type: 'tree', sha: sha('9') },
    ...Object.entries(files).map(([path, letter]) => ({ path, type: 'blob', sha: sha(letter), size: 10 })),
  ],
})

describe('compareTrees', () => {
  it('lists changed, added, removed and renamed files and leaves equal ones out', () => {
    const before = tree({ 'page.json': 'a', 'site/index.html': 'b', 'site/cu.css': 'c', 'site/anh 2.png': 'd' })
    const after = tree({ 'page.json': 'a', 'site/index.html': 'e', 'site/moi.js': 'f', 'site/anh/2.png': 'd' })
    expect(compareTrees(before, after).map(({ path, status, oldPath }) => [path, status, oldPath])).toEqual([
      ['site/anh/2.png', 'renamed', 'site/anh 2.png'],
      ['site/cu.css', 'removed', undefined],
      ['site/index.html', 'changed', undefined],
      ['site/moi.js', 'added', undefined],
    ])
  })

  it('finds nothing between equal trees and takes names such as __proto__', () => {
    expect(compareTrees(tree({ 'site/a': 'a' }), tree({ 'site/a': 'a' }))).toEqual([])
    expect(compareTrees(tree({ 'site/__proto__': 'a' }), tree({}))).toMatchObject([{ status: 'removed' }])
  })

  it('counts one copy of a removed file as renamed and the other as added', () => {
    const statuses = compareTrees(tree({ 'site/a': 'a' }), tree({ 'site/b': 'a', 'site/c': 'a' })).map((c) => c.status)
    expect(statuses).toEqual(['renamed', 'added'])
  })
})

describe('fileView', () => {
  it('shows only raster pictures as pictures', () => {
    expect(fileView('site/a.PNG')).toEqual({ type: 'image', mime: 'image/png' })
    expect(fileView('site/logo.svg')).toEqual({ type: 'text', kind: 'markup' })
  })

  it('knows sources and binary files, and reads the rest as plain text', () => {
    expect(fileView('site/index.html')).toEqual({ type: 'text', kind: 'markup' })
    expect(fileView('page.json')).toEqual({ type: 'text', kind: 'code' })
    expect(fileView('site/font.woff2')).toEqual({ type: 'binary' })
    for (const path of ['site/_headers', 'site/ghi-chu.md', 'site/a.constructor']) {
      expect(fileView(path)).toEqual({ type: 'text', kind: 'plain' })
    }
  })
})

it('names files as the owner knows them', () => {
  expect(displayPath('site/css/site.css')).toBe('css/site.css')
  expect(displayPath('page.json')).toBe('page.json (thông tin mô tả)')
})

it('refuses files that are too large on either side', () => {
  const file = (size: number) => ({ sha: sha('a'), size })
  const change = { path: 'site/a', status: 'changed' } as const
  expect(isTooLarge({ ...change, before: file(1), after: file(MAX_COMPARE_BYTES + 1) })).toBe(true)
  expect(isTooLarge({ ...change, before: file(MAX_COMPARE_BYTES), after: null })).toBe(false)
})
