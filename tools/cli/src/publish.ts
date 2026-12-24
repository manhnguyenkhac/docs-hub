import {
  COMMIT_SHA_PATTERN,
  type CommitResponse,
  checkSiteFiles,
  gitBlobSha,
  isHiddenSiteName,
  isValidSlug,
  MAX_SLUG_LENGTH,
  mayHaveCommitted,
  type PageMetaResponse,
  PublishError,
  type PublishFile,
  type PublishProgress,
  publishPage,
  RESERVED_SLUGS,
  type ScanFinding,
  type SiteProblem,
  scanFile,
  siteFilesOf,
  siteProblemMessage,
} from '@docs-hub/shared'
import { fileChanged, HubToolError, hubError, UsageError, withGivenAway } from './errors.ts'
import type { HubClient } from './hub.ts'
import { changedFields, type MetaOverrides, resolveMeta } from './page-meta.ts'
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

export const MAX_NOTE_LENGTH = 200

export interface PublishInput {
  slug: string
  /** Refuses to publish when the page exists already (`create`) or does not exist yet (`update`). */
  mode?: 'create' | 'update'
  files: PublishFile[]
  /** The files were given as text, so their names say nothing about what is in them. */
  isText?: boolean
  /** Parsed page.json that came with the files, not validated. */
  pageJson?: unknown
  meta?: MetaOverrides
  note?: string | undefined
  /** The commit of the app repository that built the files: the hub lists the version as `app-build`. */
  appCommit?: string | undefined
}

/** Everything checked and compared, nothing sent yet. */
export interface PublishPlan extends VersionPlan {
  files: PublishFile[]
  /** The version being replaced; null when the slug is new on the hub. */
  base: PageMetaResponse | null
  /** page.json came without a customer although the page has one, which then stays. */
  customerKept: boolean
  /** Publishing would only repeat the current version. */
  upToDate: boolean
  note: string | undefined
  appCommit: string | undefined
}

export function checkSlug(slug: string): void {
  if (isValidSlug(slug)) return
  throw new UsageError(
    `Slug không hợp lệ: 1–${MAX_SLUG_LENGTH} ký tự gồm chữ thường không dấu, số và gạch nối (không ở đầu hay cuối); không dùng ${[...RESERVED_SLUGS].join(', ')}.`,
  )
}

/** Checks the files and metadata and compares them with the page on the hub. Reads only. */
export async function planPublish(hub: HubClient, input: PublishInput): Promise<PublishPlan> {
  const { slug, files } = input
  checkSlug(slug)
  const note = input.note?.trim() || undefined
  if (note !== undefined && note.length > MAX_NOTE_LENGTH) {
    throw new UsageError(`Ghi chú dài quá ${MAX_NOTE_LENGTH} ký tự.`)
  }
  const base = await hub.pageMeta(slug).catch((error: unknown) => {
    if (error instanceof HubToolError && error.code === 'page_not_found') return null
    throw error
  })
  if (input.mode === 'update' && !base) throw hubError('page_not_found')
  if (input.mode === 'create' && base) throw new HubToolError('slug_taken', 'Slug này đã có trang trên hub.')
  const { meta, exclusions } = planExclusions(base, resolveMeta(base?.meta ?? null, input.pageJson, input.meta ?? {}))
  const problems = checkSiteFiles(files, meta)
  const messages = [...problems.map(siteProblemMessage), ...hiddenNames(files, problems)]
  if (messages.length > 0) {
    throw new HubToolError('invalid_site', 'Chưa đăng được vì file của trang có lỗi:', messages)
  }
  const [listed, current] = await Promise.all([hub.listedPage(slug), currentFiles(hub, slug, base)])
  const { checked, shas, warnings } = await inspectFiles(files, input.isText === true)
  const changes = compareFiles(current, shas)
  const metaChanges = base ? changedFields(base.meta, meta) : []
  const sameFiles = changes !== null && changes.unchanged === files.length && changes.removed.length === 0
  const upToDate = sameFiles && metaChanges.length === 0
  return {
    slug,
    newPage: base === null,
    meta,
    files: checked,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    base,
    currentEntry: base?.meta.entry ?? null,
    visibility: visibilityOf(listed, base === null),
    changes,
    warnings,
    metaChanges,
    customerChange: base ? customerChangeOf(listed, base.meta, meta) : null,
    exclusions,
    customerKept:
      meta.customer !== undefined &&
      input.meta?.customer === undefined &&
      input.pageJson !== undefined &&
      !Object.hasOwn(input.pageJson as object, 'customer'),
    upToDate,
    note,
    appCommit: input.appCommit,
  }
}

/**
 * A folder with dot names is usually a project, not a page: one line for each such file or folder. The hub accepts them
 * (a page in the content repo may hold a `.gitignore`), so this is a rule of these tools only.
 */
function hiddenNames(files: readonly PublishFile[], problems: readonly SiteProblem[]): string[] {
  const reported = new Set(problems.map((problem) => problem.path))
  const names = new Set<string>()
  for (const file of files) {
    const segments = file.path.split('/')
    const hidden = segments.findIndex(isHiddenSiteName)
    if (hidden !== -1 && !reported.has(file.path)) names.add(segments.slice(0, hidden + 1).join('/'))
  }
  return [...names].map(
    (name) => `"${name}" là tên ẩn (bắt đầu bằng dấu chấm), thường không thuộc trang. Hãy bỏ khỏi thư mục cần đăng.`,
  )
}

/** SHA of each file of the current version by path; null when GitHub did not list all of them. */
async function currentFiles(
  hub: HubClient,
  slug: string,
  base: PageMetaResponse | null,
): Promise<Map<string, string> | null> {
  if (!base) return new Map()
  const tree = await hub.files(slug, base.commit)
  return tree.truncated ? null : new Map(siteFilesOf(tree).map((file) => [file.path, file.sha]))
}

/**
 * Reads each file once, for its SHA and to look for secrets. The files it returns refuse to be read again with another
 * content: what is sent is what was checked.
 */
async function inspectFiles(
  files: readonly PublishFile[],
  isText: boolean,
): Promise<{ checked: PublishFile[]; shas: Map<string, string>; warnings: ScanFinding[] }> {
  const checked: PublishFile[] = []
  const shas = new Map<string, string>()
  const warnings: ScanFinding[] = []
  for (const file of files) {
    const bytes = await file.read()
    const sha = await gitBlobSha(bytes)
    shas.set(file.path, sha)
    warnings.push(...(await scanFile(file.path, async () => bytes, isText)))
    checked.push({
      ...file,
      async read() {
        const again = await file.read()
        if ((await gitBlobSha(again)) === sha) return again
        throw fileChanged(file.path)
      },
    })
  }
  return { checked, shas, warnings: mostSeriousFirst(warnings) }
}

/**
 * Sends the plan and returns the hub's answer: the new commit and what it did about the access. The caller has shown the
 * plan and asked what it needs (Answers); when the owner shares the page during the upload it stops.
 */
export async function executePublish(
  hub: HubClient,
  plan: PublishPlan,
  options: Answers & { onProgress?: (progress: PublishProgress) => void; signal?: AbortSignal } = {},
): Promise<CommitResponse> {
  const asked = answersTo(plan, options)
  let committing = false
  let commit: string
  let answered: CommitResponse | undefined
  try {
    commit = await publishPage({
      hub: hub.fetch,
      slug: plan.slug,
      meta: plan.meta,
      files: plan.files,
      base: plan.base,
      ...(plan.note === undefined ? {} : { note: plan.note }),
      appCommit: plan.appCommit,
      ...(options.signal ? { signal: options.signal } : {}),
      ...asked,
      beforeCommit: () => stopWhenShared(hub, plan),
      onCommitted: (answer) => {
        answered = answer
      },
      onProgress(progress) {
        committing ||= progress.phase === 'commit'
        options.onProgress?.(progress)
      },
    })
  } catch (error) {
    if (!(error instanceof PublishError)) throw error
    const unknown = committing && mayHaveCommitted(error)
    const failure = unknown
      ? commitUnknown(plan.slug)
      : hubError(error.code, error.status, error.problems, error.customer, error.exclusions)
    throw withGivenAway(failure, error.accessReset)
  }
  if (!COMMIT_SHA_PATTERN.test(commit)) throw commitUnknown(plan.slug)
  return { ...answered, commit }
}
