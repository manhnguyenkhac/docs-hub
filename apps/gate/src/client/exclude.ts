// Storage that never goes into a snapshot: SYNC_DEFAULT_EXCLUDE plus the page's own list (docs/ARCHITECTURE.md §4.6).
import {
  SYNC_DEFAULT_EXCLUDE,
  SYNC_EXCLUDE_MAX_PATTERN_LENGTH,
  SYNC_EXCLUDE_MAX_PATTERNS,
  SYNC_META_DB,
  type SyncExclude,
} from '../sync-protocol'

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
    if (p < pattern.length && pattern[p] !== '*' && pattern[p] === value[v]) {
      p++
      v++
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++
      mark = v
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

function matcherOf(patterns: readonly string[]): (value: string) => boolean {
  return (value) => patterns.some((pattern) => globMatch(pattern, value))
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
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null
  const record = json as Record<string, unknown>
  if (Object.keys(record).some((k) => k !== 'localStorage' && k !== 'indexedDB')) return null
  const localStorage = record.localStorage ?? []
  const indexedDB = record.indexedDB ?? []
  if (!isPatternList(localStorage) || !isPatternList(indexedDB)) return null
  return { localStorage: [...localStorage], indexedDB: [...indexedDB] }
}
