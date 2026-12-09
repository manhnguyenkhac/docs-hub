// Downloads the running version of a site (same-origin files only) into <out>/site and writes <out>/snapshot.json.
// Usage: npm run snapshot -w @docs-hub/migrate -- --url https://example.test/ --out ../docs-hub-content/pages/<slug>
//        [--extra <path>]…   (served files that nothing links to, e.g. found by vercel-check)
// <out>/site must be empty: to redo a page, snapshot into a new folder, compare, then replace site/ and snapshot.json.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { isMain, resolveOutsideRepo } from './cli.ts'
import {
  type ContentKind,
  externalHost,
  extractRefs,
  isApiPath,
  kindOf,
  pathToFile,
  sameOriginPath,
} from './extract.ts'

const MAX_FILES = 3000
const MAX_FILE_BYTES = 25 * 1024 * 1024 // Cloudflare Pages per-file limit
const FETCH_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 10
/** The statuses a browser follows; any other 3xx (e.g. 300, 304) is a final response. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
/** Extensions that are never HTML: an HTML answer for them is a host fallback, not the file. */
const NON_HTML_ASSET =
  /\.(m?js|cjs|css|json|webmanifest|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|wasm|txt|xml)$/i

export interface SnapshotFile {
  path: string
  bytes: number
  sha256: string
  contentType: string
  /** The path the host redirected to (same origin), when it differs from `path`. */
  redirectedTo?: string
}

export interface SnapshotResult {
  source: string
  fetchedAt: string
  /** Paths crawled in addition to the start page (only present when some were given). */
  extra?: string[]
  files: SnapshotFile[]
  missing: { path: string; reason: string }[]
  externalHosts: string[]
}

export interface SnapshotOptions {
  /** Same-origin paths to crawl even though nothing links to them, relative to the start URL. */
  extra?: string[]
}

/**
 * GETs `url`, following redirects one hop at a time so that no request leaves the origin or reaches an API
 * endpoint. Returns the final response and its URL (relative references resolve against it), or the reason the
 * path is not downloaded.
 */
async function fetchWithinOrigin(
  url: URL,
  fetchImpl: typeof fetch,
): Promise<{ res: Response; finalUrl: URL } | string> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchImpl(current, { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get('location') : null
    if (!location) return { res, finalUrl: current }
    await res.body?.cancel()
    const next = new URL(location, current)
    if (next.origin !== url.origin) return 'redirected to another origin'
    if (isApiPath(next.pathname)) return 'redirected to an API endpoint, not downloaded'
    current = next
  }
  return `more than ${MAX_REDIRECTS} redirects`
}

/** Crawls `startUrl` breadth-first and writes every same-origin file it references into `siteDir`. */
export async function snapshot(
  startUrl: string,
  siteDir: string,
  fetchImpl: typeof fetch = fetch,
  options: SnapshotOptions = {},
): Promise<SnapshotResult> {
  const origin = new URL(startUrl)
  const start = origin.pathname || '/'
  const queue = [start]
  // Keyed by lower-cased target file: "/" and "/index.html" are fetched once, and names that differ
  // only by case (which overwrite each other on Windows/macOS) are reported instead of saved twice.
  const startFile = pathToFile(start) ?? 'index.html'
  const seen = new Map([[startFile.toLowerCase(), startFile]])
  const files: SnapshotFile[] = []
  const missing: SnapshotResult['missing'] = []
  const external = new Set<string>()
  let indexHtml: string | undefined

  const enqueue = (ref: string, from: URL) => {
    const host = externalHost(ref, from)
    if (host) external.add(host)
    const next = sameOriginPath(ref, from)
    if (!next) return
    const file = pathToFile(next)
    if (!file) {
      missing.push({ path: next, reason: 'unsafe path' })
      return
    }
    const known = seen.get(file.toLowerCase())
    if (known !== undefined) {
      if (known !== file) missing.push({ path: next, reason: `same name as ${known} except letter case` })
      return
    }
    seen.set(file.toLowerCase(), file)
    // Server endpoints (serverless functions) are not files; GET could even have side effects.
    if (isApiPath(next)) missing.push({ path: next, reason: 'API endpoint, not downloaded' })
    else queue.push(next)
  }
  const extra = options.extra ?? []
  for (const ref of extra) enqueue(ref, origin)

  while (queue.length > 0) {
    if (files.length >= MAX_FILES) {
      for (const p of queue) missing.push({ path: p, reason: `not fetched: limit of ${MAX_FILES} files reached` })
      break
    }
    const pathname = queue.shift() as string
    const url = new URL(pathname, origin)
    try {
      const fetched = await fetchWithinOrigin(url, fetchImpl)
      if (typeof fetched === 'string') {
        missing.push({ path: pathname, reason: fetched })
        continue
      }
      const { res, finalUrl } = fetched
      if (!res.ok) {
        missing.push({ path: pathname, reason: `HTTP ${res.status}` })
        continue
      }
      const contentType = res.headers.get('content-type') ?? ''
      const body = Buffer.from(await res.arrayBuffer())
      const kind: ContentKind = kindOf(pathname, contentType)
      // Hosts with SPA rewrites answer unknown paths with index.html: that is not a real file.
      const looksLikeFallback =
        contentType.includes('text/html') &&
        (NON_HTML_ASSET.test(pathname) || (!/(\/|\.html?)$/.test(pathname) && body.toString() === indexHtml))
      if (looksLikeFallback) {
        missing.push({ path: pathname, reason: 'served the HTML fallback (file does not exist)' })
        continue
      }
      if (body.length > MAX_FILE_BYTES) {
        missing.push({ path: pathname, reason: `larger than ${MAX_FILE_BYTES} bytes` })
        continue
      }
      const file = pathToFile(pathname) as string // checked in enqueue / start
      const target = path.join(siteDir, file)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, body)
      files.push({
        path: file,
        bytes: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
        contentType,
        ...(finalUrl.href === url.href ? {} : { redirectedTo: finalUrl.pathname }),
      })
      if (pathname === start && kind === 'html') indexHtml = body.toString()
      // References in a redirected file are relative to where it was served from.
      if (kind !== 'other') for (const ref of extractRefs(kind, body.toString('utf8'))) enqueue(ref, finalUrl)
    } catch (err) {
      // One bad path (timeout, file/folder clash, filesystem error) must not lose the rest of the crawl.
      missing.push({ path: pathname, reason: `error: ${(err as Error).message.slice(0, 200)}` })
    }
  }

  return {
    source: startUrl,
    fetchedAt: new Date().toISOString(),
    ...(extra.length > 0 ? { extra } : {}),
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    missing,
    externalHosts: [...external].sort(),
  }
}

async function main() {
  const { values } = parseArgs({
    options: { url: { type: 'string' }, out: { type: 'string' }, extra: { type: 'string', multiple: true } },
  })
  if (!values.url || !values.out) {
    console.error('usage: snapshot --url <https://site/> --out <pages/<slug> folder> [--extra <path>]...')
    process.exit(2)
  }
  const outDir = resolveOutsideRepo(values.out)
  const siteDir = path.join(outDir, 'site')
  if (existsSync(siteDir) && readdirSync(siteDir).length > 0) {
    console.error(`refusing to overwrite non-empty ${siteDir}`)
    process.exit(1)
  }
  mkdirSync(siteDir, { recursive: true })
  const result = await snapshot(values.url, siteDir, fetch, { extra: values.extra })
  writeFileSync(path.join(outDir, 'snapshot.json'), `${JSON.stringify(result, null, 2)}\n`)
  const bytes = result.files.reduce((sum, f) => sum + f.bytes, 0)
  const notFound = (m: { reason: string }) => m.reason === 'HTTP 404' || m.reason.startsWith('served the HTML')
  const other = result.missing.filter((m) => !notFound(m))
  console.log(
    `${result.files.length} files (${(bytes / 1024).toFixed(0)} KB), ${result.missing.length - other.length} referenced paths not found` +
      `${other.length ? `, ${other.length} skipped or failed (see snapshot.json)` : ''}, external hosts: ${result.externalHosts.length}`,
  )
}

if (isMain(import.meta.url)) await main()
