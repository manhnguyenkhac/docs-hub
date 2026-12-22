import type { GitTree } from '@docs-hub/shared'
import type { SourceKind } from './source-lines'

// Which files differ between two versions of a page, from GitHub's file lists (path and blob SHA).

interface FileSide {
  sha: string
  size: number
}

export interface FileChange {
  /** Path in the newer version, relative to `pages/<slug>`. */
  path: string
  status: 'changed' | 'added' | 'removed' | 'renamed'
  before: FileSide | null
  after: FileSide | null
  /** Path in the older version of a renamed file. */
  oldPath?: string
}

const collator = new Intl.Collator('vi', { numeric: true })

function filesOf(tree: GitTree): Map<string, FileSide> {
  return new Map(
    tree.tree.filter((entry) => entry.type === 'blob').map(({ path, sha, size }) => [path, { sha, size: size ?? 0 }]),
  )
}

/** Files that differ, sorted by path. The same content under another path is one renamed file. */
export function compareTrees(before: GitTree, after: GitTree): FileChange[] {
  const oldFiles = filesOf(before)
  const newFiles = filesOf(after)
  const changes: FileChange[] = []
  const removed = [...oldFiles].filter(([path]) => !newFiles.has(path))
  for (const [path, file] of newFiles) {
    const old = oldFiles.get(path)
    if (old) {
      if (old.sha !== file.sha) changes.push({ path, status: 'changed', before: old, after: file })
      continue
    }
    const origin = removed.findIndex(([, gone]) => gone.sha === file.sha)
    const moved = origin === -1 ? undefined : removed.splice(origin, 1)[0]
    if (moved) changes.push({ path, status: 'renamed', before: moved[1], after: file, oldPath: moved[0] })
    else changes.push({ path, status: 'added', before: null, after: file })
  }
  for (const [path, file] of removed) changes.push({ path, status: 'removed', before: file, after: null })
  return changes.sort((a, b) => collator.compare(a.path, b.path) || (a.path < b.path ? -1 : 1))
}

/** `site/index.html` → `index.html`; page.json lies next to `site/`, so it keeps a name of its own. */
export function displayPath(path: string): string {
  return path.startsWith('site/') ? path.slice('site/'.length) : `${path} (thông tin mô tả)`
}

/** Pictures that are shown; SVG is compared as text because it is a document that can hold scripts. */
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

const SOURCE_KINDS: Record<string, SourceKind> = {
  html: 'markup',
  htm: 'markup',
  svg: 'markup',
  xml: 'markup',
  css: 'code',
  js: 'code',
  mjs: 'code',
  cjs: 'code',
  json: 'code',
  map: 'code',
  webmanifest: 'code',
}

/** Common files that are never text. A file of another type is read, and the comparison finds out. */
const BINARY_EXTENSIONS = new Set(
  (
    'woff woff2 ttf otf eot ico bmp tif tiff heic pdf zip gz br 7z rar mp3 mp4 m4a mov webm ogg wav wasm ' +
    'docx xlsx pptx doc xls ppt sqlite db'
  ).split(' '),
)

export type FileView = { type: 'image'; mime: string } | { type: 'text'; kind: SourceKind } | { type: 'binary' }

/** How the screen compares a file, from its name. */
export function fileView(path: string): FileView {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  const mime = Object.hasOwn(IMAGE_TYPES, extension) ? IMAGE_TYPES[extension] : undefined
  if (mime) return { type: 'image', mime }
  if (BINARY_EXTENSIONS.has(extension)) return { type: 'binary' }
  return { type: 'text', kind: (Object.hasOwn(SOURCE_KINDS, extension) && SOURCE_KINDS[extension]) || 'plain' }
}

/** Larger files are not downloaded: two of them would not fit in the memory of a phone tab. */
export const MAX_COMPARE_BYTES = 12 * 1024 * 1024

export function isTooLarge(change: FileChange): boolean {
  return Math.max(change.before?.size ?? 0, change.after?.size ?? 0) > MAX_COMPARE_BYTES
}
