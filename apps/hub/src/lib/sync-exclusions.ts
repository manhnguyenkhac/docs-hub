import {
  changeExclusions,
  excludedNames,
  namesWithout,
  type PageExclusions,
  type PageMeta,
  type PageMetaResponse,
  PageMetaSchema,
  SYNC_EXCLUDE_MAX_PATTERN_LENGTH,
  SYNC_EXCLUDE_MAX_PATTERNS,
  type SyncExclude,
  withExclusions,
} from '@docs-hub/shared'

// The list of browser data that never leaves the device (`syncExclude` of page.json, D-74) as the forms hold it: names
// as excludedNames() writes them, `localStorage:pin`. The hub decides what a change of the list does; the forms only
// say it beforehand.

export type ExclusionKind = keyof SyncExclude

export const EXCLUSION_KINDS: Record<ExclusionKind, string> = {
  localStorage: 'khoá localStorage',
  indexedDB: 'cơ sở dữ liệu IndexedDB',
}

/** `localStorage:pin` → the kind of storage and the name in it. */
export function splitName(name: string): { kind: ExclusionKind; text: string } {
  const kind = name.startsWith('indexedDB:') ? 'indexedDB' : 'localStorage'
  return { kind, text: name.slice(kind.length + 1) }
}

/**
 * The names on the list of a page: those of its page.json, and those in force that page.json has lost
 * (`missingExclusions`). The forms show and keep the lost ones like any other: left out of a version with sync off they
 * would go off the list, and the data would be uploaded once the page syncs again.
 */
export const listedNames = (saved: PageMeta | null, lost: readonly string[] = []): string[] => {
  const written = excludedNames(saved?.syncExclude)
  return [...written, ...namesWithout(lost, written)]
}

/** The names on the list after saving. While the page syncs, no name of `listed` comes off it (keptExclusions). */
export const namesAfter = (names: readonly string[], sync: boolean, listed: readonly string[]): string[] =>
  sync ? [...listed, ...namesWithout(names, listed)] : [...names]

const isSame = (a: readonly string[], b: readonly string[]) => a.length === b.length && namesWithout(a, b).length === 0

/** `syncExclude` for page.json; a list that did not change keeps the order and spelling it has there. */
export function excludeOf(names: readonly string[], saved: PageMeta | null): PageMeta['syncExclude'] {
  return isSame(names, excludedNames(saved?.syncExclude)) ? saved?.syncExclude : withExclusions(undefined, names)
}

/** Moves the owner's additions and removals onto the list of a newer version. */
export function mergeNames(mine: readonly string[], saved: readonly string[], current: readonly string[]): string[] {
  const removed = namesWithout(saved, mine)
  const added = namesWithout(mine, saved)
  return [...namesWithout(current, removed), ...namesWithout(added, current)]
}

const HIDDEN = /\p{Cf}/gu
const QUOTED = /^["'`“”‘’](.*)["'`“”‘’]$/s

/**
 * What the text has that the name in the code of the page most likely has not: a phone keyboard adds spaces, and a
 * copied name comes with its quotes or with characters that nobody sees. With one of them the name matches nothing, so
 * the data would be uploaded. Null when there is nothing to ask; `plain` is the text without it all.
 */
export function nameDoubt(text: string): { found: string; plain: string } | null {
  const visible = text.replace(HIDDEN, '')
  const bare = visible.trim()
  const quoted = QUOTED.exec(bare)
  const found = [
    visible !== bare && 'khoảng trắng ở đầu hoặc cuối',
    quoted && 'dấu ngoặc hoặc dấu nháy bao quanh',
    visible !== text && 'ký tự ẩn không nhìn thấy được',
  ].filter(Boolean)
  return found.length > 0 ? { found: found.join(', '), plain: (quoted?.[1] ?? bare).trim() } : null
}

/** What to say about a name on the list whose text does not show all of it; empty for any other. */
export function unseenIn(text: string): string {
  const visible = text.replace(HIDDEN, '')
  return [visible !== visible.trim() && 'có khoảng trắng ở đầu hoặc cuối tên', visible !== text && 'có ký tự ẩn']
    .filter(Boolean)
    .join(', ')
}

/** Why the text cannot join the list `names`; null when it can. */
export function nameProblem(text: string, kind: ExclusionKind, names: readonly string[]): string | null {
  if (text.trim() === '') return 'Nhập tên cần giữ trên thiết bị.'
  if (names.includes(`${kind}:${text.normalize()}`)) return 'Tên này đã có trong danh sách.'
  const others = names.map(splitName).filter((name) => name.kind === kind)
  const list = { [kind]: [...others.map((name) => name.text), text] }
  const issue = PageMetaSchema.shape.syncExclude.safeParse(list).error?.issues[0]
  // The path of a problem with the list itself ends at the kind.
  if (issue?.path.length === 1) return `Danh sách đã đủ ${SYNC_EXCLUDE_MAX_PATTERNS} ${EXCLUSION_KINDS[kind]}.`
  // sync.js counts UTF-16 units and does not run at all with a longer name; zod counts an emoji as one.
  if (issue || text.length > SYNC_EXCLUDE_MAX_PATTERN_LENGTH) {
    return `Dài quá: tối đa ${SYNC_EXCLUDE_MAX_PATTERN_LENGTH} ký tự.`
  }
  return null
}

/** What the hub answered when it refused a version for the copies of the page's data (409). */
export interface AskedByHub {
  /** The version the change was for (PageMetaResponse.tree). */
  tree: string
  /** The names it asked about. */
  names: readonly string[]
  /** The names on the list that was sent. */
  sent: readonly string[]
}

/**
 * The names for which the owner has to agree that the hub deletes every copy it keeps of the page's data, by the hub's
 * own rule; empty when it keeps none or has nothing to delete. The hub's answer counts more than what the form knows,
 * except for names that the owner has taken off the list since.
 */
export function namesToAgree(base: PageMetaResponse | null, next: PageExclusions, asked: AskedByHub | null): string[] {
  const answer = asked?.tree === base?.tree ? asked : null
  if (!base || !(base.hasCopies || answer)) return []
  const written = excludedNames(base.meta.syncExclude)
  const held = base.isListUnknown ? null : [...written, ...(base.missingExclusions ?? [])]
  const { added } = changeExclusions({ held, written, next })
  const told = answer ? answer.names.filter((name) => !answer.sent.includes(name) || next.names.includes(name)) : []
  return [...new Set([...told, ...added])]
}
