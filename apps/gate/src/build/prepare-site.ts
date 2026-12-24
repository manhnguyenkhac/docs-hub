// prepare-site: turns `pages/<slug>/` of the content repo into a Cloudflare Pages deploy folder
// (docs/ARCHITECTURE.md §4.3, D-42). Every check runs before anything is written, and anything that
// could bypass or confuse the gate is refused (default deny, D-20).
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  COMMIT_SHA_PATTERN,
  ENCODING_PREFIX_LENGTH,
  HUB_DIR,
  isReservedSiteName,
  isSecretSiteName,
  isUnsafeSiteSegment,
  isUnsupportedEncoding,
  isValidSlug,
  PAGE_INFO_FILE,
  type PageInfo,
  type PageMeta,
  SYNC_SCRIPT_FILE,
} from '@docs-hub/shared'
import { injectSyncScript, syncScriptTag } from './html.ts'
import { notFoundPage } from './not-found.ts'

export interface PrepareSiteOptions {
  /** `pages/<slug>/site` of the content repo. */
  siteDir: string
  /** Deploy folder to create; must not exist yet or be an empty folder. */
  outDir: string
  slug: string
  /** Full commit SHA of the content repo, written to `/__hub/page.json`. */
  commit: string
  meta: Pick<PageMeta, 'entry' | 'spa' | 'sync' | 'syncExclude'>
  /** Built sync.js (T5.1); required when `meta.sync` is true, ignored otherwise. */
  syncScriptPath?: string
}

export interface PrepareSiteResult {
  /** Files copied from site/. */
  files: number
  /** .html/.htm files among them. */
  htmlFiles: number
  /** HTML files that received the sync script tag. */
  injected: number
  /** created: generated Vietnamese 404.html; kept: the site's own; spa: none (Pages SPA fallback). */
  notFound: 'created' | 'kept' | 'spa'
}

/** A content or usage problem; the message is shown to the owner (Vietnamese). */
export class PrepareSiteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PrepareSiteError'
  }
}

const NOT_FOUND_FILE = '404.html'
const SPA_ENTRY = 'index.html'
const ANGULAR_SW_MANIFEST = 'ngsw.json'
const HTML_FILE = /\.html?$/i

const RESERVED_REASONS: Record<string, string> = {
  __hub: 'là vùng dành riêng của hub (/__hub/page.json, /__hub/sync.js)',
  '_worker.js': 'sẽ thay toàn bộ gate, trang không còn được bảo vệ',
  '_routes.json': 'có thể cho đường dẫn đi vòng qua gate',
  _redirects: 'có thể che hoặc thay /__hub/page.json',
  functions: 'bị Cloudflare Pages bỏ qua khi tải lên',
}

interface SiteTree {
  dirs: string[]
  files: string[]
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  // A child folder may be named `..out`: only `..` itself or `../…` leaves the parent.
  const leaves = relative === '..' || relative.startsWith(`..${path.sep}`)
  return relative === '' || (!leaves && !path.isAbsolute(relative))
}

async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Lists site/ with lstat per entry (Dirent types can be unknown) and refuses anything unsafe. */
async function scanSite(siteDir: string): Promise<SiteTree> {
  const tree: SiteTree = { dirs: [], files: [] }
  const walk = async (relativeDir: string): Promise<void> => {
    const names = (await readdir(path.join(siteDir, relativeDir))).sort()
    for (const name of names) {
      const relative = relativeDir === '' ? name : `${relativeDir}/${name}`
      if (relativeDir === '' && isReservedSiteName(name)) {
        const reason = RESERVED_REASONS[name.toLowerCase()] ?? 'là tên dành riêng'
        throw new PrepareSiteError(`site/ không được có "${name}" ở gốc: tên này ${reason}.`)
      }
      if (isUnsafeSiteSegment(name)) {
        throw new PrepareSiteError(
          `Tên không hợp lệ trong site/ (có dấu \\, ký tự điều khiển, hoặc kết thúc bằng dấu chấm/khoảng trắng): ${JSON.stringify(relative)}`,
        )
      }
      if (isSecretSiteName(name)) {
        throw new PrepareSiteError(`site/ không được có file bí mật (sẽ bị công khai cùng trang): ${relative}`)
      }
      const info = await lstat(path.join(siteDir, relative))
      if (info.isSymbolicLink()) {
        // wrangler follows links when uploading, so a link could publish files from outside site/.
        throw new PrepareSiteError(`site/ không được có liên kết tượng trưng (symlink/junction): ${relative}`)
      }
      if (info.isDirectory()) {
        tree.dirs.push(relative)
        await walk(relative)
      } else if (info.isFile()) {
        tree.files.push(relative)
      } else {
        throw new PrepareSiteError(`site/ chỉ được chứa file và thư mục thường: ${relative}`)
      }
    }
  }
  await walk('')
  return tree
}

async function checkFolders(siteDir: string, outDir: string): Promise<void> {
  const site = await lstat(siteDir).catch(() => undefined)
  if (!site?.isDirectory() || site.isSymbolicLink()) {
    throw new PrepareSiteError(`Không tìm thấy thư mục site/ (hoặc đó là symlink): ${siteDir}`)
  }
  if (isInside(siteDir, outDir) || isInside(outDir, siteDir)) {
    throw new PrepareSiteError('Thư mục đầu ra không được trùng, nằm trong hoặc chứa thư mục site/.')
  }
  if (await exists(outDir)) {
    const out = await lstat(outDir)
    if (!out.isDirectory() || out.isSymbolicLink() || (await readdir(outDir)).length > 0) {
      throw new PrepareSiteError(`Thư mục đầu ra phải chưa tồn tại hoặc đang trống: ${outDir}`)
    }
  }
}

function checkMeta(options: PrepareSiteOptions, tree: SiteTree): void {
  const { meta } = options
  const files = new Set(tree.files)
  if (!files.has(meta.entry)) {
    throw new PrepareSiteError(`Không có file entry "${meta.entry}" trong site/ (phân biệt hoa thường).`)
  }
  if (meta.spa) {
    if (meta.entry !== SPA_ENTRY) {
      throw new PrepareSiteError(
        `spa: true cần entry là "${SPA_ENTRY}" vì Cloudflare Pages chỉ trả /${SPA_ENTRY} cho đường dẫn lạ.`,
      )
    }
    if (files.has(NOT_FOUND_FILE)) {
      throw new PrepareSiteError(`spa: true không dùng được khi site/ có ${NOT_FOUND_FILE} ở gốc (Pages sẽ trả 404).`)
    }
  }
  if (meta.sync) {
    const manifest = tree.files.find((file) => path.posix.basename(file).toLowerCase() === ANGULAR_SW_MANIFEST)
    if (manifest !== undefined) {
      throw new PrepareSiteError(
        `sync: true không dùng được với service worker Angular (${manifest}): chèn sync.js làm sai mã băm trong ${ANGULAR_SW_MANIFEST}.`,
      )
    }
  }
}

async function checkSyncScript(options: PrepareSiteOptions): Promise<void> {
  if (!options.meta.sync) return
  const missing = `Trang có sync: true nhưng chưa có sync.js: truyền --sync-script <file sync.js đã build ở T5.1>, ví dụ apps/gate/dist/client/sync.js.`
  if (options.syncScriptPath === undefined) throw new PrepareSiteError(missing)
  const info = await stat(options.syncScriptPath).catch(() => undefined)
  if (!info?.isFile()) throw new PrepareSiteError(`${missing} Không đọc được: ${options.syncScriptPath}`)
}

/** With sync: true every HTML file gets the ASCII tag, so UTF-16/UTF-32 files are refused before writing. */
async function checkHtmlEncodings(siteDir: string, options: PrepareSiteOptions, tree: SiteTree): Promise<void> {
  if (!options.meta.sync) return
  const prefix = new Uint8Array(ENCODING_PREFIX_LENGTH)
  for (const file of tree.files) {
    if (!HTML_FILE.test(file)) continue
    const handle = await open(path.join(siteDir, file), 'r')
    let read: number
    try {
      ;({ bytesRead: read } = await handle.read(prefix, 0, prefix.length, 0))
    } finally {
      await handle.close()
    }
    if (isUnsupportedEncoding(prefix.subarray(0, read))) {
      throw new PrepareSiteError(
        `Không chèn được sync.js vào ${file}: file HTML mã hoá UTF-16/UTF-32, hãy lưu lại dạng UTF-8.`,
      )
    }
  }
}

/** Builds the deploy folder for one page. Validation errors leave `outDir` untouched. */
export async function prepareSite(options: PrepareSiteOptions): Promise<PrepareSiteResult> {
  const { slug, commit, meta } = options
  if (!isValidSlug(slug)) throw new PrepareSiteError(`Slug không hợp lệ: "${slug}"`)
  if (!COMMIT_SHA_PATTERN.test(commit)) {
    throw new PrepareSiteError(`Commit phải là SHA đầy đủ 40 ký tự hex chữ thường: "${commit}"`)
  }
  await checkSyncScript(options)
  const siteDir = path.resolve(options.siteDir)
  const outDir = path.resolve(options.outDir)
  await checkFolders(siteDir, outDir)
  const tree = await scanSite(siteDir)
  checkMeta(options, tree)
  await checkHtmlEncodings(siteDir, options, tree)

  // Only now write anything.
  await mkdir(outDir, { recursive: true })
  for (const dir of tree.dirs) await mkdir(path.join(outDir, dir))
  const syncTag = syncScriptTag(meta.syncExclude)
  let htmlFiles = 0
  let injected = 0
  for (const file of tree.files) {
    const source = path.join(siteDir, file)
    const target = path.join(outDir, file)
    const isHtml = HTML_FILE.test(file)
    if (isHtml) htmlFiles++
    if (isHtml && meta.sync) {
      const input = await readFile(source)
      // Encodings were checked above; the file is unchanged when it already has the tag.
      const output = injectSyncScript(input, syncTag)
      if (output !== input) injected++
      await writeFile(target, output, { flag: 'wx' })
    } else {
      await copyFile(source, target, constants.COPYFILE_EXCL)
    }
  }

  await mkdir(path.join(outDir, HUB_DIR))
  const info: PageInfo = { slug, commit }
  await writeFile(path.join(outDir, PAGE_INFO_FILE), `${JSON.stringify(info)}\n`, { flag: 'wx' })
  if (meta.sync && options.syncScriptPath !== undefined) {
    await copyFile(options.syncScriptPath, path.join(outDir, SYNC_SCRIPT_FILE), constants.COPYFILE_EXCL)
  }

  let notFound: PrepareSiteResult['notFound'] = 'spa'
  if (!meta.spa) {
    if (tree.files.includes(NOT_FOUND_FILE)) {
      notFound = 'kept'
    } else {
      await writeFile(path.join(outDir, NOT_FOUND_FILE), notFoundPage(meta.entry), { flag: 'wx' })
      notFound = 'created'
    }
  }
  return { files: tree.files.length, htmlFiles, injected, notFound }
}
