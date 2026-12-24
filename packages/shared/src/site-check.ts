import type { PageMeta } from './page-meta.ts'
import { isReservedSiteName, isSecretSiteName, isUnsafeSiteSegment } from './site.ts'
import { syncExcludeAttribute } from './sync-exclude.ts'

// The rules for `pages/<slug>/site/` (docs/ARCHITECTURE.md §3, D-42) on a list of paths, for the publish screen, the
// publish API and the CLI. prepare-site checks the real folder again at deploy time and stays the final word; it also
// covers what a path list cannot show (symlinks, HTML encodings).

/** Cloudflare Pages: 25 MiB per file. */
export const SITE_MAX_FILE_BYTES = 25 * 1024 * 1024
/** Bytes the sync script tag adds to an HTML file of a page with `sync: true`, without the list of `syncExclude`. */
export const SYNC_TAG_BYTES = 39
/**
 * Most files one publish through the hub may have: the commit request has to be parsed and checked well within 10 ms of
 * CPU, and GitHub accepts about 500 new objects an hour from one app. Cloudflare Pages allows 20,000 files; larger pages
 * go through `git push`.
 */
export const PUBLISH_MAX_FILES = 500
const MAX_PATH_LENGTH = 500

export interface SiteFile {
  /** Relative to `site/`, with `/` separators. */
  path: string
  size: number
}

export type SiteProblemCode =
  | 'no_files'
  | 'too_many_files'
  | 'unsafe_path'
  | 'reserved_name'
  | 'secret_file'
  | 'duplicate_path'
  | 'file_too_large'
  | 'entry_missing'
  | 'spa_entry'
  | 'spa_not_found_page'
  | 'sync_service_worker'

export interface SiteProblem {
  code: SiteProblemCode
  path?: string
}

const isHtml = (path: string) => /\.html?$/i.test(path)
/** Git refuses a tree with a `.git` entry, so a folder zipped together with its repository cannot be published. */
const isGitFolder = (segment: string) => segment.toLowerCase() === '.git'

/** Every problem of the file list, in a stable order; empty when the page can be published. */
export function checkSiteFiles(
  files: readonly SiteFile[],
  meta: Pick<PageMeta, 'entry' | 'spa' | 'sync' | 'syncExclude'>,
): SiteProblem[] {
  if (files.length === 0) return [{ code: 'no_files' }]
  if (files.length > PUBLISH_MAX_FILES) return [{ code: 'too_many_files' }]
  const problems: SiteProblem[] = []
  const paths = new Set<string>()
  const folders = new Set<string>()
  const tagBytes = meta.sync ? SYNC_TAG_BYTES + syncExcludeAttribute(meta.syncExclude).length : 0
  for (const { path, size } of files) {
    const segments = path.split('/')
    const unsafe = (segment: string) => segment === '' || isGitFolder(segment) || isUnsafeSiteSegment(segment)
    if (path.length > MAX_PATH_LENGTH || segments.some(unsafe)) {
      problems.push({ code: 'unsafe_path', path })
      continue
    }
    if (isReservedSiteName(segments[0] ?? '')) problems.push({ code: 'reserved_name', path })
    if (segments.some(isSecretSiteName)) problems.push({ code: 'secret_file', path })
    if (paths.has(path)) problems.push({ code: 'duplicate_path', path })
    const limit = isHtml(path) ? SITE_MAX_FILE_BYTES - tagBytes : SITE_MAX_FILE_BYTES
    if (size > limit) problems.push({ code: 'file_too_large', path })
    if (meta.sync && segments.at(-1)?.toLowerCase() === 'ngsw.json') {
      problems.push({ code: 'sync_service_worker', path })
    }
    paths.add(path)
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) folders.add(path.slice(0, end))
  }
  // The same name cannot be both a file and a folder in a git tree.
  for (const path of paths) if (folders.has(path)) problems.push({ code: 'duplicate_path', path })
  if (!paths.has(meta.entry)) problems.push({ code: 'entry_missing', path: meta.entry })
  if (meta.spa) {
    if (meta.entry !== 'index.html') problems.push({ code: 'spa_entry', path: meta.entry })
    if (paths.has('404.html')) problems.push({ code: 'spa_not_found_page', path: '404.html' })
  }
  return problems
}

/** Bytes needed by isUnsupportedEncoding: callers may pass only this prefix of a file. */
export const ENCODING_PREFIX_LENGTH = 4

/**
 * True for a UTF-16/UTF-32 file (a UTF-16 BOM, or a NUL in the first 4 bytes). The ASCII tag of sync.js does not fit into
 * such an HTML file, so prepare-site refuses it on a page with `sync: true`.
 */
export function isUnsupportedEncoding(prefix: Uint8Array): boolean {
  const first = prefix[0]
  const second = prefix[1]
  return (
    (first === 0xff && second === 0xfe) ||
    (first === 0xfe && second === 0xff) ||
    prefix.subarray(0, ENCODING_PREFIX_LENGTH).includes(0x00)
  )
}

/** The problem in Vietnamese, for the publish screen and the CLI. */
export function siteProblemMessage(problem: SiteProblem): string {
  const path = problem.path ?? ''
  switch (problem.code) {
    case 'no_files':
      return 'Chưa có file nào.'
    case 'too_many_files':
      return `Quá nhiều file: đăng qua hub tối đa ${PUBLISH_MAX_FILES} file, trang lớn hơn hãy dùng git push.`
    case 'unsafe_path':
      return `Tên file không hợp lệ: ${JSON.stringify(path)}`
    case 'reserved_name':
      return `"${path}" dùng tên dành riêng của hub hoặc Cloudflare Pages, hãy đổi tên hoặc bỏ file này.`
    case 'secret_file':
      return `"${path}" trông như file bí mật và sẽ bị công khai cùng trang, hãy bỏ file này.`
    case 'duplicate_path':
      return `"${path}" bị trùng.`
    case 'file_too_large':
      return `"${path}" lớn hơn 25 MiB.`
    case 'entry_missing':
      return `Không có file mở đầu tiên "${path}" (phân biệt hoa thường).`
    case 'spa_entry':
      return 'Ứng dụng một trang cần file mở đầu tiên là "index.html".'
    case 'spa_not_found_page':
      return 'Ứng dụng một trang không được có "404.html" ở gốc.'
    case 'sync_service_worker':
      return `Không bật được đồng bộ dữ liệu vì trang có service worker Angular ("${path}").`
  }
}
