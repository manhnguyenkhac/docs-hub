import {
  type CommitResponse,
  type GitTree,
  mayHaveCommitted,
  type PageMeta,
  PageMetaSchema,
  PUBLISH_MAX_FILES,
  type ScanFinding,
  scanFile,
  siteFilesOf,
} from '@docs-hub/shared'
import { HubToolError, hubError, withGivenAway } from './errors.ts'
import type { HubClient } from './hub.ts'
import { changedFields } from './page-meta.ts'
import { checkSlug } from './publish.ts'
import {
  type Answers,
  answersTo,
  commitUnknown,
  compareFiles,
  customerChangeOf,
  mostSeriousFirst,
  planExclusions,
  stopWhenShared,
  type VersionPlan,
} from './version-plan.ts'
import { visibilityOf } from './visibility.ts'

export interface RestorePlan extends VersionPlan {
  /** The older version whose files and page.json come back. */
  restoredFrom: string
  /** The newest commit of the page when it was compared; null when the page has none. */
  comparedWith: string | null
}

/** Compares an older version with the current one and looks into the files that would come back. Reads only. */
export async function planRestore(hub: HubClient, slug: string, commit: string): Promise<RestorePlan> {
  checkSlug(slug)
  // The newest commit, whether or not the catalog lists the page yet: the hub replaces what is in the folder now.
  const [newest] = (await hub.versions(slug)).versions
  const [listed, old, current, base] = await Promise.all([
    hub.listedPage(slug),
    hub.files(slug, commit),
    newest ? hub.files(slug, newest.commit).catch(nullWhenDeleted) : null,
    newest ? hub.pageMeta(slug).catch(nullWhenUnreadable) : null,
  ])
  if (current?.sha === old.sha) throw hubError('already_current')
  const oldMeta = await pageJsonOf(hub, old)
  if (!oldMeta) throw hubError('invalid_version')
  const isBroken = current !== null && base === null
  const { meta, exclusions } = planExclusions(base, oldMeta, { isRestore: true, isBroken })
  const files = siteFilesOf(old)
  return {
    slug,
    newPage: current === null,
    restoredFrom: commit,
    comparedWith: newest?.commit ?? null,
    meta,
    files,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    currentEntry: base?.meta.entry ?? null,
    visibility: visibilityOf(listed, current === null),
    changes: compareFiles(current ? shasOf(current) : new Map(), shasOf(old)),
    warnings: mostSeriousFirst(await scanReturning(hub, files, current)),
    metaChanges: base ? changedFields(base.meta, meta) : [],
    customerChange: current ? customerChangeOf(listed, base?.meta ?? null, meta) : null,
    exclusions,
  }
}

/**
 * Makes the older version the newest one again and returns the hub's answer: the new commit and what it did about the
 * access. The caller has shown the plan and asked what it needs.
 */
export async function executeRestore(
  hub: HubClient,
  plan: RestorePlan,
  answers: Answers = {},
): Promise<CommitResponse> {
  const asked = answersTo(plan, answers)
  await stopWhenShared(hub, plan)
  // The request has no base to check against: what was compared must still be the newest version.
  const [newest] = (await hub.versions(plan.slug)).versions
  if ((newest?.commit ?? null) !== plan.comparedWith) throw hubError('page_changed')
  try {
    return await hub.restore(plan.slug, plan.restoredFrom, asked)
  } catch (error) {
    if (!(error instanceof HubToolError)) throw error
    const lost = error.code === 'timeout' || error.code === 'aborted' || mayHaveCommitted(error)
    if (lost) throw withGivenAway(commitUnknown(plan.slug), error.accessReset)
    const given = error.accessReset === 'done'
    if (error.code !== 'already_current' || answers.customerChange !== 'transfer' || given) throw error
    // Somebody else restored it after the plan was made, maybe as a corrected name.
    const kept = 'Việc giao cho khách khác chưa được thực hiện: kiểm tra quyền xem của trang trên hub.'
    throw new HubToolError(error.code, `${error.message} ${kept}`)
  }
}

/** The newest commit of a page that was deleted has no folder any more; restoring makes the page again. */
function nullWhenDeleted(error: unknown): null {
  if (error instanceof HubToolError && error.code === 'version_not_found') return null
  throw error
}

/** The page was deleted, or its page.json is missing or broken. */
function nullWhenUnreadable(error: unknown): null {
  if (error instanceof HubToolError && ['page_not_found', 'invalid_meta'].includes(error.code)) return null
  throw error
}

const shasOf = (tree: GitTree) =>
  tree.truncated ? null : new Map(siteFilesOf(tree).map((file) => [file.path, file.sha]))

/** null when the version has no page.json or a broken one: such a version could not be deployed. */
async function pageJsonOf(hub: HubClient, tree: GitTree): Promise<PageMeta | null> {
  const entry = tree.tree.find(({ path, type }) => path === 'page.json' && type === 'blob')
  if (!entry) return null
  const bytes = await hub.blob(entry.sha)
  try {
    return PageMetaSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
  } catch {
    return null
  }
}

const PARALLEL_READS = 4

/** Looks into the files that the current version does not have: they were perhaps taken out because of a secret. */
async function scanReturning(
  hub: HubClient,
  files: ReturnType<typeof siteFilesOf>,
  current: GitTree | null,
): Promise<ScanFinding[]> {
  // Only files of the site: the same content elsewhere in the page folder is not part of the page.
  const known = new Set(current ? siteFilesOf(current).map((file) => file.sha) : [])
  const returning = files.filter((file) => !known.has(file.sha))
  if (returning.length > PUBLISH_MAX_FILES) {
    throw new HubToolError(
      'too_many_files',
      `Bản này khác bản hiện tại hơn ${PUBLISH_MAX_FILES} file nên không kiểm tra hết được ở đây. Hãy khôi phục trên hub.`,
    )
  }
  const findings: ScanFinding[] = []
  let failure: unknown
  for (let start = 0; start < returning.length && failure === undefined; start += PARALLEL_READS) {
    const scans = returning.slice(start, start + PARALLEL_READS).map((file) =>
      // A hub that does not answer is an error of its own, not a file that is no text.
      scanFile(file.path, () =>
        hub.blob(file.sha).catch((error: unknown) => {
          failure = error
          throw error
        }),
      ),
    )
    findings.push(...(await Promise.all(scans)).flat())
  }
  if (failure !== undefined) throw failure
  return findings
}
