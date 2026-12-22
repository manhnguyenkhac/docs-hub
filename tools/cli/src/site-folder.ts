import type { Stats } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { PUBLISH_MAX_FILES, type PublishFile } from '@docs-hub/shared'
import { HubToolError, UsageError } from './errors.ts'

/** Left behind by Git, desktops and archives inside a site folder, in lower case; never meant to be published. */
const IGNORED_NAMES: ReadonlySet<string> = new Set(['.git', '.ds_store', 'thumbs.db', 'desktop.ini', '__macosx'])
const MAX_PAGE_JSON_BYTES = 64 * 1024

export interface SiteFolder {
  /** Real path of the folder whose files become the page: no link, mapped drive or short name in it. */
  dir: string
  /** Sorted by path. */
  files: PublishFile[]
  /** Parsed page.json next to `site/`, not validated; undefined when the folder is the site itself. */
  pageJson: unknown
  /** Paths left out because of IGNORED_NAMES, sorted. */
  ignored: string[]
}

/**
 * Reads what `dir` would publish: `dir` itself, or its `site/` when `dir` is laid out like `pages/<slug>/` of the
 * content repo (`page.json` next to `site/`). Links are refused, never followed: they could reach out of the folder.
 */
export async function readSiteFolder(dir: string): Promise<SiteFolder> {
  // The folder the user names may be reached through a link; everything below it may not.
  const root = await stat(dir).catch(() => null)
  if (!root?.isDirectory()) throw new UsageError(`Không có thư mục "${dir}".`)
  const pageJsonFile = path.join(dir, 'page.json')
  const siteDir = path.join(dir, 'site')
  const isPageFolder = (await statOf(pageJsonFile))?.isFile() && (await statOf(siteDir))?.isDirectory()
  const folder: SiteFolder = {
    dir: await realpath(isPageFolder ? siteDir : dir),
    files: [],
    pageJson: isPageFolder ? await readPageJson(pageJsonFile) : undefined,
    ignored: [],
  }
  if ((await readdir(folder.dir)).some((name) => name.toLowerCase() === '.git')) {
    throw new HubToolError(
      'project_folder',
      `Thư mục "${folder.dir}" có .git, tức là cả một dự án chứ không phải riêng trang. Hãy chọn đúng thư mục chứa file của trang, ví dụ dist/ hoặc site/.`,
    )
  }
  const refused: string[] = []
  await walk(folder, '', refused)
  if (refused.length > 0) {
    throw new HubToolError(
      'not_regular_file',
      'Thư mục có liên kết (symlink, junction) hoặc mục không phải file thường, không đăng được. Hãy thay bằng file thật hoặc xoá đi:',
      refused,
    )
  }
  folder.files.sort((a, b) => (a.path < b.path ? -1 : 1))
  folder.ignored.sort()
  return folder
}

const statOf = (file: string): Promise<Stats | null> => lstat(file).catch(() => null)

async function walk(folder: SiteFolder, prefix: string, refused: string[]): Promise<void> {
  for (const name of await readdir(path.join(folder.dir, prefix))) {
    // checkSiteFiles reports the excess; a home folder named by mistake is not read to the end.
    if (folder.files.length > PUBLISH_MAX_FILES) return
    const relative = `${prefix}${name}`
    if (IGNORED_NAMES.has(name.toLowerCase())) {
      folder.ignored.push(relative)
      continue
    }
    const file = path.join(folder.dir, prefix, name)
    const info = await lstat(file)
    if (info.isDirectory()) await walk(folder, `${relative}/`, refused)
    else if (info.isFile()) folder.files.push(diskFile(relative, file, info.size))
    else refused.push(relative)
  }
}

function diskFile(relative: string, file: string, size: number): PublishFile {
  return {
    path: relative,
    size,
    async read() {
      const bytes = await readFile(file)
      // A build may still be writing: the size is already part of what was checked and announced.
      if (bytes.byteLength !== size) {
        throw new HubToolError('file_changed', `"${relative}" thay đổi trong lúc đăng nên đã dừng. Chạy lại lệnh.`)
      }
      return bytes
    },
  }
}

async function readPageJson(file: string): Promise<unknown> {
  const invalid = new HubToolError('invalid_metadata', `"${file}" không phải JSON hợp lệ.`)
  if ((await stat(file)).size > MAX_PAGE_JSON_BYTES) throw invalid
  const text = await readFile(file, 'utf8')
  try {
    // The JSON error is dropped: it quotes the content of the file.
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw invalid
  }
}
