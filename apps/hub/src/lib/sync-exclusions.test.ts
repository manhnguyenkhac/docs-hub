import type { PageMeta, PageMetaResponse } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import {
  type AskedByHub,
  excludeOf,
  listedNames,
  mergeNames,
  nameDoubt,
  nameProblem,
  namesAfter,
  namesToAgree,
  splitName,
  unseenIn,
} from './sync-exclusions'

const PIN = 'localStorage:pin'
const KEY = 'indexedDB:khoa-rieng'
const meta = (sync: boolean, syncExclude?: PageMeta['syncExclude']): PageMeta => ({
  title: 'Sổ tay',
  type: 'app',
  project: 'Dự án A',
  status: 'active',
  tags: [],
  entry: 'index.html',
  spa: false,
  sync,
  ...(syncExclude && { syncExclude }),
})
const base = (page: PageMeta, more: Partial<PageMetaResponse> = {}): PageMetaResponse => ({
  meta: page,
  commit: 'a'.repeat(40),
  tree: 'b'.repeat(40),
  ...more,
})

it('tells the kind of storage from the name, also when the name looks like a kind', () => {
  expect(splitName(PIN)).toEqual({ kind: 'localStorage', text: 'pin' })
  expect(splitName('localStorage:indexedDB:a')).toEqual({ kind: 'localStorage', text: 'indexedDB:a' })
  expect(splitName('indexedDB: a ')).toEqual({ kind: 'indexedDB', text: ' a ' })
})

describe('the list after saving', () => {
  const saved = meta(true, { localStorage: ['pin'] })

  it('starts with the names of page.json and those that it has lost', () => {
    expect(listedNames(null)).toEqual([])
    expect(listedNames(saved)).toEqual([PIN])
    expect(listedNames(saved, [KEY, PIN])).toEqual([PIN, KEY])
  })

  it('keeps every listed name while the page syncs, and none without', () => {
    expect(namesAfter([KEY], true, [PIN])).toEqual([PIN, KEY])
    expect(namesAfter([KEY], false, [PIN])).toEqual([KEY])
    expect(namesAfter([PIN], true, [])).toEqual([PIN])
  })

  it('is written as page.json has it, untouched when nothing changed', () => {
    const list = { indexedDB: ['b', 'a'], localStorage: ['khoa\u0301'] }
    expect(excludeOf(['indexedDB:a', 'indexedDB:b', 'localStorage:kho\u00e1'], meta(true, list))).toBe(list)
    expect(excludeOf([PIN, KEY], null)).toEqual({ localStorage: ['pin'], indexedDB: ['khoa-rieng'] })
    expect(excludeOf([], null)).toBeUndefined()
    expect(excludeOf([], saved)).toBeUndefined()
  })
})

it('moves additions and removals onto the list of a newer version', () => {
  expect(mergeNames([KEY], [PIN], [PIN, 'localStorage:token'])).toEqual(['localStorage:token', KEY])
  expect(mergeNames([PIN], [PIN], [PIN, KEY])).toEqual([PIN, KEY])
  expect(mergeNames([PIN, KEY], [PIN], [KEY])).toEqual([KEY])
})

describe('nameDoubt', () => {
  it('finds what the code of a page most likely does not have, and the name without it', () => {
    const spaces = 'khoảng trắng ở đầu hoặc cuối'
    const quotes = 'dấu ngoặc hoặc dấu nháy bao quanh'
    const hidden = 'ký tự ẩn không nhìn thấy được'
    expect(nameDoubt('pin ')).toEqual({ found: spaces, plain: 'pin' })
    for (const text of ['"pin"', "'pin'", '`pin`', '“pin”', '‘pin’', '" pin "']) {
      expect(nameDoubt(text), text).toEqual({ found: quotes, plain: 'pin' })
    }
    expect(nameDoubt('pi\u200bn')).toEqual({ found: hidden, plain: 'pin' })
    expect(nameDoubt('\ufeffpin')).toEqual({ found: hidden, plain: 'pin' })
    expect(nameDoubt(' "pin\u200b" ')).toEqual({ found: `${spaces}, ${quotes}, ${hidden}`, plain: 'pin' })
    expect(nameDoubt('""')).toEqual({ found: quotes, plain: '' })
  })

  it('asks nothing about any other name', () => {
    for (const text of ['pin', 'app:pin', 'nháp:*', 'mã "chính"', "l'app", '"', 'a b', '{"id":1}', '😀']) {
      expect(nameDoubt(text), text).toBeNull()
    }
  })
})

it('says what the text of a name on the list does not show', () => {
  expect(unseenIn('pin')).toBe('')
  expect(unseenIn('"pin"')).toBe('')
  expect(unseenIn(' pin')).toBe('có khoảng trắng ở đầu hoặc cuối tên')
  expect(unseenIn('pi\u200bn ')).toBe('có khoảng trắng ở đầu hoặc cuối tên, có ký tự ẩn')
})

describe('nameProblem', () => {
  it('takes names with spaces, colons, stars and Vietnamese letters', () => {
    for (const text of ['pin', ' pin ', 'app:pin', 'nháp:*', 'x'.repeat(200)]) {
      expect(nameProblem(text, 'localStorage', []), text).toBeNull()
    }
  })

  it('refuses an empty name, a double and one that is too long', () => {
    expect(nameProblem('', 'localStorage', [])).toBe('Nhập tên cần giữ trên thiết bị.')
    expect(nameProblem('  ', 'indexedDB', [])).toBe('Nhập tên cần giữ trên thiết bị.')
    expect(nameProblem('pin', 'localStorage', [PIN])).toBe('Tên này đã có trong danh sách.')
    expect(nameProblem('khoa\u0301', 'indexedDB', ['indexedDB:kho\u00e1'])).toBe('Tên này đã có trong danh sách.')
    // Another kind of storage, letter case or space is another name.
    expect(nameProblem('pin', 'indexedDB', [PIN])).toBeNull()
    expect(nameProblem('PIN', 'localStorage', [PIN])).toBeNull()
    expect(nameProblem('pin ', 'localStorage', [PIN])).toBeNull()
    expect(nameProblem('x'.repeat(201), 'localStorage', [])).toBe('Dài quá: tối đa 200 ký tự.')
    // 101 characters for zod, 202 for sync.js, which would not run at all.
    expect(nameProblem('😀'.repeat(101), 'localStorage', [])).toBe('Dài quá: tối đa 200 ký tự.')
  })

  it('counts the names of each kind on its own', () => {
    const full = Array.from({ length: 50 }, (_, index) => `localStorage:k${index}`)
    expect(nameProblem('pin', 'localStorage', full)).toBe('Danh sách đã đủ 50 khoá localStorage.')
    expect(nameProblem('pin', 'localStorage', full.slice(1))).toBeNull()
    expect(nameProblem('khoa-rieng', 'indexedDB', full)).toBeNull()
  })
})

describe('namesToAgree', () => {
  const stored = base(meta(true, { localStorage: ['pin'] }), { hasCopies: true })
  const next = (...names: string[]) => ({ sync: true, names })

  it('asks for new names only, and only when the hub keeps copies', () => {
    expect(namesToAgree(stored, next(PIN, KEY), null)).toEqual([KEY])
    expect(namesToAgree(stored, next(PIN), null)).toEqual([])
    expect(namesToAgree(base(stored.meta), next(PIN, KEY), null)).toEqual([])
    expect(namesToAgree(null, next(PIN), null)).toEqual([])
    // The copies go whether the page syncs or not.
    expect(namesToAgree(stored, { sync: false, names: [PIN, KEY] }, null)).toEqual([KEY])
  })

  it('asks for every name when the hub has lost its note, and for none that it only has to write back', () => {
    expect(namesToAgree({ ...stored, isListUnknown: true }, next(PIN), null)).toEqual([PIN])
    expect(namesToAgree(base(meta(true), { hasCopies: true, missingExclusions: [PIN] }), next(), null)).toEqual([])
  })

  it('goes by what the hub asked about, until the owner takes the name off again', () => {
    const asked: AskedByHub = { tree: stored.tree, names: [KEY, 'localStorage:token'], sent: [PIN, KEY] }
    // The form knew of no copies.
    const unaware = base(stored.meta)
    expect(namesToAgree(unaware, next(PIN, KEY), asked)).toEqual([KEY, 'localStorage:token'])
    expect(namesToAgree(unaware, next(PIN), asked)).toEqual(['localStorage:token'])
    expect(namesToAgree(unaware, next(PIN), { ...asked, names: [KEY] })).toEqual([])
    // From then on it knows that there are copies.
    expect(namesToAgree(unaware, next(PIN, KEY, 'localStorage:ma'), asked)).toContain('localStorage:ma')
    // An answer about an earlier version says nothing about this one.
    expect(namesToAgree({ ...unaware, tree: 'c'.repeat(40) }, next(PIN, KEY), asked)).toEqual([])
  })
})
