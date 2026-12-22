import { describe, expect, it } from 'vitest'
import {
  changeExclusions,
  excludedNames,
  excludeFingerprint,
  fitsExclusionLimits,
  keptExclusions,
  namesWithout,
  SYNC_EXCLUDE_MAX_PATTERNS,
  syncExcludeAttribute,
  withExclusions,
} from './sync-exclude.ts'

/** What an HTML parser gives the script: only `&quot;` may stand for something else in the attribute. */
function parsedValue(attribute: string): unknown {
  const value = /^ data-sync-exclude="([^"]*)"$/.exec(attribute)?.[1]
  expect(value?.replaceAll('&quot;', '')).not.toMatch(/[&<>']|[^ -~]/)
  return JSON.parse((value ?? '').replaceAll('&quot;', '"'))
}

const [NFC, NFD] = ['khoá'.normalize('NFC'), 'khoá'.normalize('NFD')]

describe('excludedNames', () => {
  it('is the same for lists that exclude the same, whatever their order, repeats and Unicode form', () => {
    expect(excludedNames()).toEqual([])
    expect(excludedNames({ localStorage: [], indexedDB: [] })).toEqual([])
    const names = excludedNames({ localStorage: ['b', NFC], indexedDB: ['b'] })
    expect(names).toEqual(['indexedDB:b', 'localStorage:b', `localStorage:${NFC}`])
    expect(excludedNames({ indexedDB: ['b', 'b'], localStorage: [NFD, 'b', NFC] })).toEqual(names)
  })
})

describe('a list that changes', () => {
  const before = { localStorage: ['pin', NFC], indexedDB: ['cache'] }
  const names = excludedNames(before)

  it('namesWithout: another order or Unicode form is no other name, another kind of storage or a wider pattern is', () => {
    expect(namesWithout(names, excludedNames({ indexedDB: ['cache'], localStorage: [NFD, 'pin'] }))).toEqual([])
    expect(namesWithout(excludedNames({ localStorage: ['pin*', 'cache', 'pin'] }), names)).toEqual([
      'localStorage:cache',
      'localStorage:pin*',
    ])
  })

  it('keeps every name in a version that syncs; one can only go with a version that does not', () => {
    const shorter = excludedNames({ localStorage: ['pin'] })
    expect(keptExclusions(names, { sync: true, names: shorter })).toEqual(['indexedDB:cache', `localStorage:${NFC}`])
    expect(keptExclusions(names, { sync: false, names: shorter })).toEqual([])
    expect(keptExclusions([], { sync: true, names: shorter })).toEqual([])
  })

  it('changeExclusions joins the hub’s list with the one of page.json, and names what the copies were made without', () => {
    const change = { held: ['a', 'b'], written: ['a', 'c'], next: { sync: true, names: ['c', 'd'] } }
    expect(changeExclusions(change)).toEqual({ kept: ['a', 'b'], added: ['d'] })
    const off = { ...change, next: { sync: false, names: ['c', 'd'] } }
    expect(changeExclusions(off)).toEqual({ kept: [], added: ['d'] })
    expect(changeExclusions({ ...off, isRestore: true })).toEqual({ kept: ['a', 'b'], added: ['d'] })
    // Without a note of the hub nobody knows which names the copies were made without.
    expect(changeExclusions({ ...change, held: null })).toEqual({ kept: ['a'], added: ['a', 'c', 'd'] })
    expect(changeExclusions({ held: [], written: ['a'], next: { sync: true, names: ['a'] } }).added).toEqual([])
  })

  it('withExclusions adds names to the list as it is written, and leaves it alone when there are none', () => {
    const list = { localStorage: [NFD, 'b'] }
    expect(withExclusions(list, [])).toBe(list)
    expect(withExclusions(undefined, [])).toBeUndefined()
    expect(withExclusions(list, ['indexedDB:cache', 'localStorage:a:b'])).toEqual({
      localStorage: [NFD, 'b', 'a:b'],
      indexedDB: ['cache'],
    })
    expect(withExclusions(undefined, names)).toEqual({ localStorage: [NFC, 'pin'], indexedDB: ['cache'] })
  })

  it('fitsExclusionLimits counts each kind of storage by itself', () => {
    const full = Array.from({ length: SYNC_EXCLUDE_MAX_PATTERNS }, (_, i) => `k${i}`)
    expect(fitsExclusionLimits()).toBe(true)
    expect(fitsExclusionLimits({ localStorage: full, indexedDB: full })).toBe(true)
    expect(fitsExclusionLimits({ indexedDB: [...full, 'x'] })).toBe(false)
  })
})

describe('excludeFingerprint', () => {
  it('is empty without a list, and else 16 hex characters that only the names decide', async () => {
    expect(await excludeFingerprint([])).toBe('')
    const pin = await excludeFingerprint(excludedNames({ localStorage: ['pin'] }))
    expect(pin).toMatch(/^[0-9a-f]{16}$/)
    expect(await excludeFingerprint(excludedNames({ localStorage: ['pin', 'pin'] }))).toBe(pin)
    const others = [{ indexedDB: ['pin'] }, { localStorage: ['pin2'] }, { localStorage: ['pin'], indexedDB: ['x'] }]
    for (const list of others) expect(await excludeFingerprint(excludedNames(list))).not.toBe(pin)
  })
})

describe('syncExcludeAttribute', () => {
  it('is empty when nothing is excluded, so the page keeps the plain tag', () => {
    for (const nothing of [undefined, {}, { localStorage: [] }, { localStorage: [], indexedDB: [] }]) {
      expect(syncExcludeAttribute(nothing)).toBe('')
    }
  })

  it('writes both lists as JSON', () => {
    expect(syncExcludeAttribute({ localStorage: ['draft-*'], indexedDB: ['cache'] })).toBe(
      ' data-sync-exclude="{&quot;localStorage&quot;:[&quot;draft-*&quot;],&quot;indexedDB&quot;:[&quot;cache&quot;]}"',
    )
    expect(parsedValue(syncExcludeAttribute({ indexedDB: ['cache'] }))).toEqual({
      localStorage: [],
      indexedDB: ['cache'],
    })
  })

  it('keeps every character of a pattern without leaving the attribute or depending on the encoding of the page', () => {
    const patterns = [
      `"quote" and 'quote'`,
      '"></script><script>alert(1)</script>',
      '&quot;&amp;&lt;',
      'back\\slash \\" \\u0041',
      'nháp:Đơn hàng*',
      'nha\u0301p',
      '🔒 khoá',
      '\ud800 alone',
      ' tab\t, line\n, nul\0, separator\u2028 ',
    ]
    const lists = { localStorage: patterns, indexedDB: patterns.toReversed() }
    expect(parsedValue(syncExcludeAttribute(lists))).toEqual(lists)
  })
})
