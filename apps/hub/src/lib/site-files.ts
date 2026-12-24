import { PageMetaSchema } from '@docs-hub/shared'

// What the owner picked, turned into the files of `site/`: portable paths, no leftovers of the operating system, and
// an entry file that exists. Every path that is left out is reported, never dropped silently.

export interface ChosenFile {
  /** Relative to `site/`, with `/` separators. */
  path: string
  blob: Blob
}

/** Files the operating system or git leaves in a folder (any letter case); they are never part of a page. */
const LEFTOVERS: ReadonlySet<string> = new Set(['__macosx', '.ds_store', 'thumbs.db', 'desktop.ini', '.git'])

export const isHtml = (path: string) => /\.html?$/i.test(path)

/**
 * Cleans a list of picked or unzipped files: `\` becomes `/`, names become NFC (macOS may store "ả" as two characters
 * while links use one), leftovers are skipped and one folder shared by every file is stripped.
 */
export function cleanSiteFiles<T extends { path: string }>(files: readonly T[]): { files: T[]; skipped: string[] } {
  const kept: T[] = []
  const skipped: string[] = []
  for (const file of files) {
    const path = file.path
      .replaceAll('\\', '/')
      .replace(/^(?:\.\/)+/, '')
      .normalize('NFC')
    if (path.split('/').some((segment) => LEFTOVERS.has(segment.toLowerCase()))) skipped.push(path)
    else kept.push({ ...file, path })
  }
  const first = kept[0]?.path ?? ''
  const top = first.slice(0, first.indexOf('/') + 1)
  // A leading `/` or `../` is not a folder to strip: it stays and is refused as an unsafe path.
  if (top.length > 1 && top !== '../' && kept.every((file) => file.path.startsWith(top))) {
    return { files: kept.map((file) => ({ ...file, path: file.path.slice(top.length) })), skipped }
  }
  return { files: kept, skipped }
}

/** HTML files that page.json accepts as `entry`. */
export function entryOptions(paths: readonly string[]): string[] {
  return paths.filter((path) => PageMetaSchema.shape.entry.safeParse(path).success)
}

/** By the names that build tools and guides give it. */
const SERVICE_WORKER = /(?:^|[/_-])(?:sw|service[_-]?worker)(?:[._-][^/]*)?\.m?js$/i

/** A file that is probably the page's own service worker, which may go on showing the HTML it has stored. */
export const serviceWorkerIn = (paths: readonly string[]): string | undefined =>
  paths.find((path) => SERVICE_WORKER.test(path))

/** The file that is clearly meant to open first, or null when the owner has to choose. */
export function suggestEntry(paths: readonly string[]): string | null {
  const pages = entryOptions(paths).filter((path) => path !== '404.html')
  const home = pages.find((path) => path === 'index.html') ?? pages.find((path) => /^index\.html?$/i.test(path))
  return home ?? (pages.length === 1 ? (pages[0] ?? null) : null)
}

export interface FittedSite<T> {
  files: T[]
  entry: string
  /** What was adjusted, to tell the owner. */
  change: { kind: 'renamed' | 'entry'; from: string; to: string } | null
}

/**
 * Makes the chosen files and the wanted entry agree when there is one sensible answer. A lone HTML file takes the name
 * of the entry: nothing links to it by name, and the page keeps its address. In a set of files links may use the name,
 * so the entry follows the file instead, unless the owner asks to rename it.
 */
export function fitEntry<T extends { path: string }>(
  files: readonly T[],
  entry: string,
  rename = false,
): FittedSite<T> {
  const unchanged: FittedSite<T> = { files: [...files], entry, change: null }
  if (files.some((file) => file.path === entry)) return unchanged
  const alone = files.length === 1 && isHtml(files[0]?.path ?? '')
  const suggested = alone ? files[0]?.path : suggestEntry(files.map((file) => file.path))
  if (!suggested) return unchanged
  if (alone || rename) {
    return {
      files: files.map((file) => (file.path === suggested ? { ...file, path: entry } : file)),
      entry,
      change: { kind: 'renamed', from: suggested, to: entry },
    }
  }
  return { files: [...files], entry: suggested, change: { kind: 'entry', from: entry, to: suggested } }
}

/** Without the file at `index`; null when nothing is left. fitEntry keeps the order, so its indexes fit too. */
export function withoutFile<T>(files: readonly T[], index: number): T[] | null {
  const rest = files.filter((_, at) => at !== index)
  return rest.length > 0 ? rest : null
}

export interface FileRow<T> {
  file: T
  /** Place in the chosen files: two of them can have the same path. */
  index: number
  rejected: boolean
}

/** The files to list, those that stop the page from being published first. */
export function fileRows<T extends { path: string }>(
  files: readonly T[],
  problems: readonly { path?: string }[],
): FileRow<T>[] {
  const bad = new Set(problems.map((problem) => problem.path))
  const rows = files.map((file, index) => ({ file, index, rejected: bad.has(file.path) }))
  return [...rows.filter((row) => row.rejected), ...rows.filter((row) => !row.rejected)]
}

/** Files of the current version that the new one no longer has. */
export function removedPaths(current: readonly { path: string }[], next: readonly { path: string }[]): string[] {
  const kept = new Set(next.map((file) => file.path))
  return current.map((file) => file.path).filter((path) => !kept.has(path))
}

const number = new Intl.NumberFormat('vi', { maximumFractionDigits: 1 })

/** `1536` → `1,5 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${number.format(bytes / 1024)} KB`
  return `${number.format(bytes / 1024 / 1024)} MB`
}
