// Which browser data of a page with `sync: true` is never uploaded (docs/ARCHITECTURE.md §4.6): `syncExclude` of
// page.json, which prepare-site writes onto the script tag of sync.js. No imports: sync.js bundles the constants through
// `@docs-hub/shared/sync-exclude`, and the index of this package would bring zod along.

/** Patterns are globs where `*` matches any run of characters and every other character matches itself, case-sensitive. */
export interface SyncExclude {
  /** localStorage key patterns. */
  localStorage: string[]
  /** IndexedDB database name patterns. */
  indexedDB: string[]
}

/**
 * Attribute of the injected `<script src="/__hub/sync.js">` with the page's own exclusions: JSON
 * `{"localStorage":[…],"indexedDB":[…]}` (both optional). When the attribute is present but invalid, sync.js does not run
 * at all (fail closed).
 */
export const SYNC_EXCLUDE_ATTRIBUTE = 'data-sync-exclude'
/** Limits of each list, in page.json and in the attribute: patterns, and UTF-16 units per pattern. */
export const SYNC_EXCLUDE_MAX_PATTERNS = 50
export const SYNC_EXCLUDE_MAX_PATTERN_LENGTH = 200

/**
 * kv_cache key prefix (+ slug) of the list that is in force for a page: JSON
 * `{ names: excludedNames(…), fingerprint: excludeFingerprint(names), missing?: string[] }`. Never expires. The hub
 * writes it for every page that syncs, also with an empty list, and for every other page that has or had a list. The
 * gate refuses to sync a page that goes by another list, or that has no row.
 * `missing`: the names that page.json lacks although they are in force, for the owner to see.
 */
export const SYNC_EXCLUDE_PREFIX = 'sync:exclude:'

/**
 * The names on both lists with their kind of storage before them: `localStorage:pin`. In NFC, sorted and each once, so
 * that two lists are the same exactly when this is. Whether one pattern covers another is not looked at.
 */
export function excludedNames({ localStorage = [], indexedDB = [] }: Partial<SyncExclude> = {}): string[] {
  const names = [...localStorage.map((name) => `localStorage:${name}`), ...indexedDB.map((name) => `indexedDB:${name}`)]
  return [...new Set(names.map((name) => name.normalize()))].sort()
}

/** The names that are not among `others`; both from excludedNames(). */
export const namesWithout = (names: readonly string[], others: readonly string[]): string[] =>
  names.filter((name) => !others.includes(name))

export interface PageExclusions {
  /** Whether the page syncs. */
  sync: boolean
  /** excludedNames() of its list. */
  names: readonly string[]
}

/**
 * A version that syncs takes no name off the list: what was uploaded once cannot be taken back, and a name that is
 * missing from a new page.json looks the same whether it was removed or forgotten. These names of the list `before` stay
 * on it although `next` lacks them, also when the page did not sync until now: its list may have been declared first. A
 * name goes with a version that has `sync` off and the shorter list, and stays off when the page syncs again.
 */
export const keptExclusions = (before: readonly string[], next: PageExclusions): string[] =>
  next.sync ? namesWithout(before, next.names) : []

export interface ExclusionChange {
  /** The list in force, as the hub has noted it; null without a note: the page has never synced, or the note is lost. */
  held: readonly string[] | null
  /** excludedNames() of the page.json that is replaced: a push that the hub has not seen may have made it longer. */
  written: readonly string[]
  next: PageExclusions
  /** An older version comes back, which cannot know the names of later ones: it takes none off, whatever `sync` is. */
  isRestore?: boolean
}

/**
 * What a new version does to the list. `kept`: the names that stay although the version lacks them. `added`: the names
 * that copies of the page's data may have been made without, so the hub deletes those copies and asks before. Without a
 * note that is every name. With one, those that page.json has already are left out: for a push that the hub has not seen
 * it deletes the copies whatever happens here.
 */
export function changeExclusions({ held, written, next, isRestore = false }: ExclusionChange) {
  const before = [...new Set([...(held ?? []), ...written])].sort()
  const kept = keptExclusions(before, { sync: next.sync || isRestore, names: next.names })
  const added = namesWithout([...next.names, ...kept].sort(), held ? before : [])
  return { kept, added }
}

/** The list with these names (from excludedNames) added at its end. */
export function withExclusions<T extends Partial<SyncExclude> | undefined>(list: T, names: readonly string[]) {
  if (names.length === 0) return list
  const add = (kind: keyof SyncExclude) => {
    const patterns = names.filter((name) => name.startsWith(`${kind}:`)).map((name) => name.slice(kind.length + 1))
    return patterns.length > 0 && { [kind]: [...(list?.[kind] ?? []), ...patterns] }
  }
  return { ...list, ...add('localStorage'), ...add('indexedDB') } as Partial<SyncExclude>
}

/** Whether page.json and the attribute can hold the list. */
export const fitsExclusionLimits = ({ localStorage = [], indexedDB = [] }: Partial<SyncExclude> = {}) =>
  Math.max(localStorage.length, indexedDB.length) <= SYNC_EXCLUDE_MAX_PATTERNS

/** SHA-256 of the bytes in hex. sync.js uses it for its checksums too: it has no room for two of them. */
export async function digestHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  let hex = ''
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/** Short mark of a list from excludedNames(), which sync.js sends to the gate with every request. Empty: no list. */
export async function excludeFingerprint(names: string[]): Promise<string> {
  return names.length > 0 ? (await digestHex(new TextEncoder().encode(JSON.stringify(names)))).slice(0, 16) : ''
}

/**
 * The attribute with a space before it; empty when nothing is excluded, so that such a page keeps the plain tag. Only
 * ASCII without `<`, `>`, `&` or `'`, as JSON escapes: a pattern reads the same whatever encoding the page is in.
 */
export function syncExcludeAttribute(exclude: Partial<SyncExclude> = {}): string {
  const { localStorage = [], indexedDB = [] } = exclude
  if (localStorage.length + indexedDB.length === 0) return ''
  const json = JSON.stringify({ localStorage, indexedDB }).replace(
    /[^ -~]|[<>&']/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
  return ` ${SYNC_EXCLUDE_ATTRIBUTE}="${json.replaceAll('"', '&quot;')}"`
}
