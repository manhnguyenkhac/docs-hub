import {
  type CatalogPage,
  type CatalogVisibility,
  type CommitResponse,
  type CustomerChange,
  type CustomerNames,
  changeExclusions,
  excludedNames,
  fitsExclusionLimits,
  namesWithout,
  type PageMeta,
  type PageMetaResponse,
  type ScanFinding,
  withExclusions,
} from '@docs-hub/shared'
import { COPIES_DELETION_TEXT, customerChangeText, HubToolError, hubError } from './errors.ts'
import type { HubClient } from './hub.ts'
import { isShared, visibilityLine, visibilityOf } from './visibility.ts'

// What publishing and restoring have in common: both put a new version in the place of the current one.

/** How the files of the new version differ from the current ones. */
export interface FileChanges {
  added: string[]
  changed: string[]
  removed: string[]
  unchanged: number
}

/** Everything the owner has to know before the new version is made; nothing was changed yet. */
export interface VersionPlan {
  slug: string
  newPage: boolean
  /** page.json of the new version. */
  meta: PageMeta
  files: { path: string; size: number }[]
  bytes: number
  /** File the current version opens first; null for a new page and when its page.json is broken. */
  currentEntry: string | null
  /** Who can open the page; null when it exists but the hub does not list it yet. A new page is private. */
  visibility: CatalogVisibility | null
  /** null when GitHub did not list every file: what would be removed is then unknown. */
  changes: FileChanges | null
  /** Most serious first. */
  warnings: ScanFinding[]
  /** Metadata fields that differ from the current version. */
  metaChanges: string[]
  /** The customer changes, which needs an answer: `rename` or `transfer` (CustomerChange). */
  customerChange: CustomerNames | null
  exclusions: ExclusionPlan
}

/** What the new version changes about the data that is never uploaded (`syncExclude`); names as `localStorage:pin`. */
export interface ExclusionPlan {
  /** Stays on the devices from now on. Empty for a new page. */
  added: string[]
  /** Uploaded from now on, when the page syncs. */
  removed: string[]
  /** The new version does not name them, but the hub keeps them on the list, so `meta` has them. */
  kept: string[]
  /** The hub deletes every copy of the page's data that it keeps, because of `added`; that needs the owner's consent. */
  deletesCopies: boolean
  /** page.json on the hub lacks names of its list, so the page does not sync until a version has them again. */
  isPaused: boolean
}

/**
 * The hub's rule for the list (changeExclusions): what it will write, and what that does. `isRestore`: it takes no name
 * off the list then. `base` is null for a new page, and `isBroken` when page.json of the current version cannot be read:
 * the hub may then keep copies made without any of the names.
 */
export function planExclusions(
  base: PageMetaResponse | null,
  next: PageMeta,
  { isRestore = false, isBroken = false } = {},
): { meta: PageMeta; exclusions: ExclusionPlan } {
  const names = excludedNames(next.syncExclude)
  const missing = base?.missingExclusions ?? []
  const written = excludedNames(base?.meta.syncExclude)
  const held = base?.isListUnknown || isBroken ? null : [...written, ...missing]
  const change = changeExclusions({ held, written, next: { sync: next.sync, names }, isRestore })
  const { kept } = change
  const syncExclude = withExclusions(next.syncExclude, kept)
  if (!fitsExclusionLimits(syncExclude)) throw hubError('too_many_exclusions')
  const added = base || isBroken ? change.added : []
  return {
    meta: kept.length > 0 ? { ...next, syncExclude } : next,
    exclusions: {
      added,
      removed: namesWithout([...written, ...missing].sort(), [...names, ...kept]),
      kept,
      deletesCopies: added.length > 0 && (isBroken || base?.hasCopies === true),
      isPaused: missing.length > 0,
    },
  }
}

/** The plan's names and those that only the hub knew of, once the version is written. */
export const keptNames = ({ exclusions }: Pick<VersionPlan, 'exclusions'>, done: CommitResponse | null): string[] =>
  [...new Set([...exclusions.kept, ...(done?.keptExclusions ?? [])])].sort()

/** Compares two lists of files, path to SHA; null stands for a list that is not complete. */
export function compareFiles(
  current: ReadonlyMap<string, string> | null,
  next: ReadonlyMap<string, string> | null,
): FileChanges | null {
  if (!current || !next) return null
  const changes: FileChanges = { added: [], changed: [], removed: [], unchanged: 0 }
  for (const [path, sha] of next) {
    if (!current.has(path)) changes.added.push(path)
    else if (current.get(path) === sha) changes.unchanged += 1
    else changes.changed.push(path)
  }
  changes.removed.push(...[...current.keys()].filter((path) => !next.has(path)))
  return changes
}

/** Lists are cut at the end. */
const WARNING_ORDER: readonly ScanFinding['kind'][] = ['private_key', 'token', 'private_ip', 'not_scanned']

export function mostSeriousFirst(warnings: readonly ScanFinding[]): ScanFinding[] {
  return warnings.toSorted((a, b) => WARNING_ORDER.indexOf(a.kind) - WARNING_ORDER.indexOf(b.kind))
}

/**
 * Another customer, by the hub's rule: the one in page.json of the newest version, the catalog's only when that page.json
 * is broken (`current` null). The hub asks again for other names than these, so they have to be the hub's. A new page
 * has nothing to change.
 */
export function customerChangeOf(
  listed: CatalogPage | undefined,
  current: PageMeta | null,
  next: PageMeta,
): CustomerNames | null {
  const to = next.customer ?? null
  const from = current ? (current.customer ?? null) : listed?.customer
  return from === undefined || from === to ? null : { from, to }
}

/**
 * The answer to send, with the names it answers for: the hub asks again when it finds others. None when the customer
 * stays, so that a stray one never counts. Refuses before anything is sent when the customer changes and there is no
 * answer; the hub would refuse too, after the uploads.
 */
export function customerChangeAnswer(
  plan: Pick<VersionPlan, 'customerChange'>,
  answer: CustomerChange | undefined,
): { customerChange: CustomerChange; customer: CustomerNames } | undefined {
  if (!plan.customerChange) return undefined
  if (answer) return { customerChange: answer, customer: plan.customerChange }
  throw new HubToolError('customer_change_required', `Chưa ghi gì: ${customerChangeText(plan.customerChange)}`)
}

/** What the owner has said about the plan. */
export interface Answers {
  customerChange?: CustomerChange | undefined
  /** The hub may delete every copy of the page's data that it keeps, for the names in the plan. */
  deleteCopies?: boolean | undefined
}

/** Whether the plan still needs the consent. A page that goes to another customer loses its copies in any case. */
export const needsCopiesConsent = (
  { customerChange, exclusions }: Pick<VersionPlan, 'customerChange' | 'exclusions'>,
  answers: Answers,
): boolean =>
  exclusions.deletesCopies && !answers.deleteCopies && !(customerChange && answers.customerChange === 'transfer')

/** Every answer as the hub takes it. Refuses, before anything is sent, what the hub would refuse after the uploads. */
export function answersTo(plan: Pick<VersionPlan, 'customerChange' | 'exclusions'>, answers: Answers) {
  const customer = customerChangeAnswer(plan, answers.customerChange)
  const { added } = plan.exclusions
  if (needsCopiesConsent(plan, answers)) {
    throw new HubToolError('copies_deletion_required', `Chưa ghi gì: ${COPIES_DELETION_TEXT} Các tên đó:`, added)
  }
  return { ...customer, ...(answers.deleteCopies && added.length > 0 && { deleteCopiesFor: added }) }
}

/**
 * Runs right before the new version is made, which can be minutes after the owner saw the plan: other people must not
 * get to see a version when the owner was shown another level.
 */
export async function stopWhenShared(hub: HubClient, plan: VersionPlan): Promise<void> {
  const visibility = visibilityOf(await hub.listedPage(plan.slug), plan.newPage)
  if (!isShared(visibility) || visibility === plan.visibility) return
  throw new HubToolError(
    'shared_page',
    `Đã dừng trước khi ghi phiên bản: quyền xem của "${plan.slug}" vừa đổi. ${visibilityLine(visibility)}. Chạy lại nếu vẫn muốn.`,
  )
}

export const commitUnknown = (slug: string) =>
  new HubToolError(
    'commit_unknown',
    `Mất kết quả ở bước ghi phiên bản: có thể đã ghi xong. Xem danh sách phiên bản của "${slug}" trước khi thử lại.`,
  )
