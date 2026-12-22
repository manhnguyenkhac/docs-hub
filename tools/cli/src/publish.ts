import {
  type CatalogVisibility,
  COMMIT_SHA_PATTERN,
  checkSiteFiles,
  gitBlobSha,
  isHiddenSiteName,
  isScannable,
  isValidSlug,
  MAX_SLUG_LENGTH,
  type PageMeta,
  type PageMetaResponse,
  PublishError,
  type PublishFile,
  type PublishProgress,
  publishPage,
  RESERVED_SLUGS,
  type ScanFinding,
  type SiteProblem,
  scanText,
  siteFilesOf,
  siteProblemMessage,
} from '@docs-hub/shared'
import { HubToolError, hubError, UsageError } from './errors.ts'
import type { HubClient } from './hub.ts'
import { changedFields, type MetaOverrides, resolveMeta } from './page-meta.ts'
import { isShared, pageVisibility, visibilityLine } from './visibility.ts'

export const MAX_NOTE_LENGTH = 200
/** Larger files are not searched for secrets, which the plan then says. */
const MAX_SCAN_BYTES = 5 * 1024 * 1024

export interface PublishInput {
  slug: string
  /** Refuses to publish when the page exists already (`create`) or does not exist yet (`update`). */
  mode?: 'create' | 'update'
  files: PublishFile[]
  /** Parsed page.json that came with the files, not validated. */
  pageJson?: unknown
  meta?: MetaOverrides
  note?: string | undefined
}

/** How the files differ from the version the page has now. */
export interface FileChanges {
  added: string[]
  changed: string[]
  removed: string[]
  unchanged: number
}

/** Something in the content to know before publishing; `not_scanned`: the file was too large to look into. */
export interface PublishWarning {
  kind: ScanFinding['kind'] | 'not_scanned'
  path: string
  /** Addresses, for `private_ip` only. */
  samples: string[]
}

/** Most serious first: lists are cut at the end. */
const WARNING_ORDER: readonly PublishWarning['kind'][] = ['private_key', 'token', 'private_ip', 'not_scanned']

/** Everything checked and compared, nothing sent yet. */
export interface PublishPlan {
  slug: string
  meta: PageMeta
  files: PublishFile[]
  bytes: number
  /** null when the slug is new on the hub. */
  base: PageMetaResponse | null
  /** Who can open the page; null when it exists but the hub does not list it yet. A new page is private. */
  visibility: CatalogVisibility | null
  /** null when the current version has too many files for GitHub to list at once. */
  changes: FileChanges | null
  warnings: PublishWarning[]
  /** Metadata fields that differ from the current version. */
  metaChanges: string[]
  /** Publishing would only repeat the current version. */
  upToDate: boolean
  note: string | undefined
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
  const meta = resolveMeta(base?.meta ?? null, input.pageJson, input.meta ?? {})
  const problems = checkSiteFiles(files, meta)
  const messages = [...problems.map(siteProblemMessage), ...hiddenNames(files, problems)]
  if (messages.length > 0) {
    throw new HubToolError('invalid_site', 'Chưa đăng được vì file của trang có lỗi:', messages)
  }
  const [visibility, current] = await Promise.all([
    pageVisibility(hub, slug, base !== null),
    currentFiles(hub, slug, base),
  ])
  const { changes, warnings } = await inspectFiles(files, current)
  const metaChanges = base ? changedFields(base.meta, meta) : []
  const sameFiles = changes !== null && changes.unchanged === files.length && changes.removed.length === 0
  return {
    slug,
    meta,
    files,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    base,
    visibility,
    changes,
    warnings,
    metaChanges,
    upToDate: sameFiles && metaChanges.length === 0,
    note,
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

/** Compares the files with the current ones and looks for secrets in them, reading each file at most once. */
async function inspectFiles(
  files: readonly PublishFile[],
  current: ReadonlyMap<string, string> | null,
): Promise<{ changes: FileChanges | null; warnings: PublishWarning[] }> {
  const changes: FileChanges = { added: [], changed: [], removed: [], unchanged: 0 }
  const warnings: PublishWarning[] = []
  for (const file of files) {
    const { path } = file
    const before = current?.get(path)
    const scan = isScannable(path) && file.size <= MAX_SCAN_BYTES
    const bytes = scan || before !== undefined ? await file.read() : new Uint8Array()
    if (scan) warnings.push(...scanText(path, new TextDecoder().decode(bytes)))
    else if (isScannable(path)) warnings.push({ kind: 'not_scanned', path, samples: [] })
    if (before === undefined) changes.added.push(path)
    else if (before === (await gitBlobSha(bytes))) changes.unchanged += 1
    else changes.changed.push(path)
  }
  const sent = new Set(files.map((file) => file.path))
  changes.removed.push(...[...(current?.keys() ?? [])].filter((path) => !sent.has(path)))
  warnings.sort((a, b) => WARNING_ORDER.indexOf(a.kind) - WARNING_ORDER.indexOf(b.kind))
  return { changes: current && changes, warnings }
}

/** Answers to the commit request that leave open whether GitHub has the commit. */
const MAYBE_COMMITTED = /^(?:network|github_error|internal_error|bad_response|http_5\d\d)$/

/**
 * Sends the plan and returns the new commit. The caller has shown `plan.visibility`; when the owner shares the page
 * during the upload it stops, unless `sharedPage` says that this is agreed too.
 */
export async function executePublish(
  hub: HubClient,
  plan: PublishPlan,
  options: { onProgress?: (progress: PublishProgress) => void; signal?: AbortSignal; sharedPage?: boolean } = {},
): Promise<string> {
  const stopWhenShared = async () => {
    const visibility = await pageVisibility(hub, plan.slug, plan.base !== null)
    if (!isShared(visibility)) return
    throw new HubToolError(
      'shared_page',
      `Đã dừng trước khi ghi phiên bản: "${plan.slug}" được chia sẻ trong lúc gửi file. ${visibilityLine(visibility)}. Đăng lại nếu vẫn muốn.`,
    )
  }
  const unknown = new HubToolError(
    'commit_unknown',
    `Mất kết quả ở bước ghi phiên bản: có thể đã ghi xong. Xem danh sách phiên bản của "${plan.slug}" trước khi đăng lại.`,
  )
  let committing = false
  let commit: string
  try {
    commit = await publishPage({
      hub: hub.fetch,
      slug: plan.slug,
      meta: plan.meta,
      files: plan.files,
      base: plan.base,
      ...(plan.note === undefined ? {} : { note: plan.note }),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.sharedPage || isShared(plan.visibility) ? {} : { beforeCommit: stopWhenShared }),
      onProgress(progress) {
        committing ||= progress.phase === 'commit'
        options.onProgress?.(progress)
      },
    })
  } catch (error) {
    if (!(error instanceof PublishError)) throw error
    if (committing && MAYBE_COMMITTED.test(error.code)) throw unknown
    throw hubError(error.code, error.status, error.problems)
  }
  if (!COMMIT_SHA_PATTERN.test(commit)) throw unknown
  return commit
}
