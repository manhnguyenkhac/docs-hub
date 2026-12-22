// Storage that never goes into a snapshot: SYNC_DEFAULT_EXCLUDE plus the page's own list (docs/ARCHITECTURE.md §4.6).
import {
  SYNC_DEFAULT_EXCLUDE,
  SYNC_EXCLUDE_MAX_PATTERN_LENGTH,
  SYNC_EXCLUDE_MAX_PATTERNS,
  SYNC_META_DB,
  type SyncExclude,
} from '../sync-protocol'
import { isRecord } from './codec'

export interface ExcludeMatcher {
  localStorageKey(key: string): boolean
  database(name: string): boolean
}

/** Glob match where `*` matches any run of characters; iterative, O(pattern × value) at worst (no regex backtracking). */
export function globMatch(pattern: string, value: string): boolean {
  let p = 0
  let v = 0
  let star = -1
  let mark = 0
  while (v < value.length) {
    if (pattern[p] === '*') {
      star = p++
      mark = v
    } else if (pattern[p] === value[v]) {
      p++
      v++
    } else if (star >= 0) {
      p = star + 1
      v = ++mark
    } else {
      return false
    }
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}

/** In NFC: a name that looks the same on the list and in the storage is the same, however either was typed. */
function matcherOf(list: readonly string[]): (value: string) => boolean {
  const patterns = list.map((pattern) => pattern.normalize())
  return (value) => {
    const name = value.normalize()
    return patterns.some((pattern) => globMatch(pattern, name))
  }
}

/** Matcher for SYNC_DEFAULT_EXCLUDE, what sync.js itself stores and the page's extra patterns. */
export function createExcludeMatcher(extra: SyncExclude = { localStorage: [], indexedDB: [] }): ExcludeMatcher {
  const key = matcherOf([...SYNC_DEFAULT_EXCLUDE.localStorage, ...extra.localStorage])
  const db = matcherOf([...SYNC_DEFAULT_EXCLUDE.indexedDB, ...extra.indexedDB])
  return {
    localStorageKey: (name) => name === SYNC_META_DB || key(name),
    database: (name) => name === SYNC_META_DB || db(name),
  }
}

const isPatternList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= SYNC_EXCLUDE_MAX_PATTERNS &&
  value.every((p) => typeof p === 'string' && p.length > 0 && p.length <= SYNC_EXCLUDE_MAX_PATTERN_LENGTH)

/**
 * Parses the SYNC_EXCLUDE_ATTRIBUTE value. A missing attribute means no extra patterns; anything that does not
 * match the contract returns null so the caller can refuse to run.
 */
export function parseExcludeAttribute(value: string | null): SyncExclude | null {
  if (value === null) return { localStorage: [], indexedDB: [] }
  let json: unknown
  try {
    json = JSON.parse(value)
  } catch {
    return null
  }
  if (!isRecord(json)) return null
  const { localStorage = [], indexedDB = [], ...others } = json
  if (Object.keys(others).length > 0 || !isPatternList(localStorage) || !isPatternList(indexedDB)) return null
  return { localStorage, indexedDB }
}
