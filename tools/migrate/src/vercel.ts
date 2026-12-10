// Checks a page backup against its production deployment on Vercel and keeps the deployment files that are
// not served as static files (build config, serverless function sources) in <page>/vercel/.
// Usage: npm run vercel-check -w @docs-hub/migrate -- --host <old production host> --page ../docs-hub-content/pages/<slug>
//
// - Needs VERCEL_TOKEN for the personal account that owns the projects (team projects are not supported). The
//   token can also read project environment variables and delete deployments: give it a short expiry and revoke
//   it after the migration. It is only sent to api.vercel.com and is never printed or written.
// - Writes <page>/deployment.json; prints counts only, so file names stay in the private content repo.
// - Supports plain static uploads (CLI, drag and drop) and Build Output API uploads. Git deployments have no file
//   tree in the API: their repository, commit and build settings are recorded instead. An upload that Vercel built
//   (framework, build command or output directory set) serves files that are not in the tree: nothing is compared,
//   the build settings are recorded and the check exits with 1.
// - Re-running overwrites deployment.json and kept files; files dropped from the deployment stay in vercel/.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { isMain, resolveOutsideRepo } from './cli.ts'
import { pathToFile } from './extract.ts'

const API = 'https://api.vercel.com'
const TIMEOUT_MS = 30_000
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
export const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9]+$/
export const PROJECT_ID = /^prj_[A-Za-z0-9]+$/
/** File uids are the SHA-1 of the uploaded bytes. */
export const FILE_UID = /^[0-9a-f]{40}$/
/** Uploaded files that Vercel reads as project config and does not serve (checked on the live hosts: 404). */
const NOT_SERVED = new Set(['package.json', 'vercel.json'])
/** Build Output API uploads (drag and drop, prebuilt): only static/ is served. */
export const OUTPUT = '.vercel/output/'
const STATIC = `${OUTPUT}static/`

export interface TreeEntry {
  path: string
  type: string
  uid?: string
}

export type EntryKind = 'site' | 'config' | 'function' | 'unknown'
/** `conflict`: another entry maps to the same file once letter case is ignored (one file on Windows/macOS). */
export type EntryStatus = 'same' | 'different' | 'missing' | 'kept' | 'listed' | 'conflict'

export interface CheckedEntry extends TreeEntry {
  kind: EntryKind
  /** Where the file lives in the page folder: site/… (served) or vercel/… (kept). */
  target?: string
  status: EntryStatus
}

export interface DeploymentReport {
  checkedAt: string
  host: string
  projectId: string | null
  deployment: { id: string; url: string | null; source: string | null; target: string | null; createdAt: string | null }
  /** False for Git deployments: the API only has file trees of CLI and drag-and-drop uploads. */
  fileTree: boolean
  /**
   * Only for an upload that Vercel built: it serves the build output, which is not in the tree, so the uploaded
   * files are sources and were not compared with site/.
   */
  build?: { framework: string | null; buildCommand: string | null; outputDirectory: string | null }
  git?: {
    repo: string | null
    ref: string | null
    sha: string | null
    rootDirectory: string | null
    framework: string | null
    buildCommand: string | null
    outputDirectory: string | null
  }
  entries: CheckedEntry[]
  /** Files in site/ that the deployment does not contain. */
  notInDeployment: string[]
  summary: Record<EntryStatus, number>
}

export const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex')
export const str = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null)
/** Reads a nested field of an untrusted JSON value (API responses are checked by hand: this tool has no dependencies). */
export const field = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>(
    (v, k) => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined),
    value,
  )
/** A literal relative file path made safe for the page folder, or null if it could escape it. */
const safeFile = (rel: string) => pathToFile(`/${rel.split('/').map(encodeURIComponent).join('/')}`)

/** Flattens the nested tree of GET /v6/deployments/{id}/files into one entry per file or function. */
export function flattenTree(nodes: unknown, prefix = ''): TreeEntry[] {
  if (!Array.isArray(nodes)) throw new Error('Vercel API: expected a file tree (array)')
  const entries: TreeEntry[] = []
  for (const node of nodes) {
    const name = str(field(node, 'name'))
    const type = str(field(node, 'type'))
    if (!name || !type) throw new Error('Vercel API: malformed file tree entry')
    const full = prefix ? `${prefix}/${name}` : name
    if (type === 'directory') {
      entries.push(...flattenTree(field(node, 'children') ?? [], full))
      continue
    }
    const uid = str(field(node, 'uid'))
    entries.push(uid ? { path: full, type, uid } : { path: full, type })
  }
  return entries
}

/**
 * Where an uploaded file (under `src/` in the tree) belongs. A Build Output API upload serves only
 * `.vercel/output/static/`; a plain upload serves everything except `api/` function sources and project config.
 * A served file whose name cannot be stored safely is `site` without a target (reported as missing); anything
 * else without a safe name (build outputs, unsafe paths) is `unknown` and only listed.
 */
export function classify(treePath: string, buildOutputApi: boolean): { kind: EntryKind; target?: string } {
  if (!treePath.startsWith('src/')) return { kind: 'unknown' }
  const raw = treePath.slice('src/'.length)
  const rel = safeFile(raw)
  if (buildOutputApi) {
    if (raw.startsWith(STATIC))
      return rel ? { kind: 'site', target: `site/${rel.slice(STATIC.length)}` } : { kind: 'site' }
    if (!rel) return { kind: 'unknown' }
    return { kind: rel.startsWith(`${OUTPUT}functions/`) ? 'function' : 'config', target: `vercel/${rel}` }
  }
  if (raw.startsWith('api/') || NOT_SERVED.has(raw)) {
    if (!rel) return { kind: 'unknown' }
    return { kind: rel.startsWith('api/') ? 'function' : 'config', target: `vercel/${rel}` }
  }
  return rel ? { kind: 'site', target: `site/${rel}` } : { kind: 'site' }
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((p) => statSync(path.join(dir, p)).isFile())
    .map((p) => p.split(path.sep).join('/'))
    .sort()
}

export interface CheckOptions {
  /** Production host of the old project, e.g. `my-page.vercel.app`. */
  host: string
  /** The page folder in the content repo (holds site/). */
  pageDir: string
  token: string
  fetchImpl?: typeof fetch
}

export type VercelCall = (label: string, apiPath: string) => Promise<unknown>

/**
 * GET on api.vercel.com with the token. Never follows redirects and never echoes a network error message (some
 * contain the token); API errors keep only Vercel's error code and message.
 */
export function vercelApi(token: string, fetchImpl: typeof fetch = fetch): VercelCall {
  return async (label, apiPath) => {
    let status: number
    let text: string
    try {
      // No redirects: the token must only ever reach the endpoints named here.
      const res = await fetchImpl(`${API}${apiPath}`, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      status = res.status
      text = await res.text()
    } catch (err) {
      // Never echo the error message: some (an invalid header value) contain the token.
      const code = str(field(err, 'cause', 'code'))
      throw new Error(`Vercel API ${label}: request failed (${(err as Error).name}${code ? `, ${code}` : ''})`)
    }
    if (status < 200 || status > 299) {
      let detail = ''
      try {
        const error = field(JSON.parse(text), 'error')
        const code = str(field(error, 'code'))
        if (code) detail = ` (${code}: ${String(field(error, 'message') ?? '').slice(0, 200)})`
      } catch {}
      throw new Error(`Vercel API ${label}: HTTP ${status}${detail}`)
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`Vercel API ${label}: the response is not JSON`)
    }
  }
}

/** Downloads one uploaded file of a deployment and checks its bytes against the uid (their SHA-1). */
export async function downloadFile(call: VercelCall, deploymentId: string, uid: string): Promise<Buffer> {
  const data = field(await call('file content', `/v8/deployments/${deploymentId}/files/${uid}`), 'data')
  if (typeof data !== 'string') throw new Error('Vercel API file content: expected base64 data')
  const bytes = Buffer.from(data, 'base64')
  // Errors name the uid, not the file: file names stay out of the console.
  if (sha1(bytes) !== uid) throw new Error(`file ${uid.slice(0, 10)}: downloaded bytes do not match its SHA-1`)
  return bytes
}

export async function checkDeployment({ host, pageDir, token, fetchImpl = fetch }: CheckOptions) {
  if (!HOST.test(host)) throw new Error('invalid --host: expected a host name such as my-page.vercel.app')
  const call = vercelApi(token, fetchImpl)

  const alias = await call('alias', `/v4/aliases/${host}`)
  const deploymentId = str(field(alias, 'deploymentId'))
  if (!deploymentId || !DEPLOYMENT_ID.test(deploymentId)) throw new Error('Vercel API alias: no valid deployment id')
  const d = await call('deployment', `/v13/deployments/${deploymentId}`)
  const createdAt = field(d, 'createdAt')
  const projectId = str(field(d, 'projectId')) ?? str(field(alias, 'projectId'))
  const report: DeploymentReport = {
    checkedAt: new Date().toISOString(),
    host,
    projectId: projectId && PROJECT_ID.test(projectId) ? projectId : null,
    deployment: {
      id: deploymentId,
      url: str(field(d, 'url')),
      source: str(field(d, 'source')),
      target: str(field(d, 'target')),
      createdAt: typeof createdAt === 'number' ? new Date(createdAt).toISOString() : null,
    },
    fileTree: false,
    entries: [],
    notInDeployment: [],
    summary: { same: 0, different: 0, missing: 0, kept: 0, listed: 0, conflict: 0 },
  }

  if (report.deployment.source === 'git') {
    const project = report.projectId ? await call('project', `/v9/projects/${report.projectId}`) : {}
    const meta = (key: string) => str(field(d, 'meta', key))
    const org = meta('githubCommitOrg') ?? meta('githubOrg')
    const repo = meta('githubCommitRepo') ?? meta('githubRepo')
    const setting = (key: string) => str(field(d, 'projectSettings', key)) ?? str(field(project, key))
    report.git = {
      repo: org && repo ? `${org}/${repo}` : null,
      ref: str(field(d, 'gitSource', 'ref')) ?? meta('githubCommitRef'),
      sha: str(field(d, 'gitSource', 'sha')) ?? meta('githubCommitSha'),
      rootDirectory: str(field(project, 'rootDirectory')),
      framework: setting('framework'),
      buildCommand: setting('buildCommand'),
      outputDirectory: setting('outputDirectory'),
    }
  } else {
    const entries = flattenTree(await call('file tree', `/v6/deployments/${deploymentId}/files`))
    report.fileTree = true
    const buildOutputApi = entries.some((e) => e.path === `src/${OUTPUT}config.json`)
    const setting = (key: string) => str(field(d, 'projectSettings', key))
    const build = {
      framework: setting('framework'),
      buildCommand: setting('buildCommand'),
      outputDirectory: setting('outputDirectory'),
    }
    const built = !buildOutputApi && Object.values(build).some(Boolean)
    if (built) report.build = build
    const download = (uid: string) => downloadFile(call, deploymentId, uid)
    const claimed = new Set<string>()
    const served = new Set<string>()
    for (const entry of entries) {
      const checked = await checkEntry(entry, { buildOutputApi, built }, pageDir, download, claimed)
      report.entries.push(checked)
      report.summary[checked.status]++
      if (checked.kind === 'site' && checked.target) served.add(checked.target.slice('site/'.length))
    }
    // Different names can still be one file on disk (8.3 short names, links, case rules the key above misses):
    // check every kept file again now that all are written.
    for (const entry of report.entries) {
      if (entry.status !== 'kept' || !entry.target) continue
      if (sha1(readFileSync(path.join(pageDir, ...entry.target.split('/')))) === entry.uid) continue
      entry.status = 'conflict'
      report.summary.kept--
      report.summary.conflict++
    }
    if (!built) report.notInDeployment = listFiles(path.join(pageDir, 'site')).filter((f) => !served.has(f))
  }

  writeFileSync(path.join(pageDir, 'deployment.json'), `${JSON.stringify(report, null, 2)}\n`)
  return report
}

async function checkEntry(
  entry: TreeEntry,
  upload: { buildOutputApi: boolean; built: boolean },
  pageDir: string,
  download: (uid: string) => Promise<Buffer>,
  claimed: Set<string>,
): Promise<CheckedEntry> {
  if (entry.type !== 'file' || !entry.uid) {
    const kind: EntryKind = entry.type === 'lambda' || entry.type === 'middleware' ? 'function' : 'unknown'
    return { ...entry, kind, status: 'listed' }
  }
  const { kind, target } = classify(entry.path, upload.buildOutputApi)
  // A built upload's files are build inputs, not what the host serves.
  if (upload.built && kind === 'site') return { ...entry, kind: 'unknown', status: 'listed' }
  // A served file that site/ cannot hold under its name is missing from the backup.
  if (!target) return { ...entry, kind, status: kind === 'site' ? 'missing' : 'listed' }
  // Names that differ only by case or Unicode form are one file on Windows and macOS: never let one replace another.
  const key = target.normalize('NFC').toUpperCase().toLowerCase()
  if (claimed.has(key)) return { ...entry, kind, target, status: 'conflict' }
  claimed.add(key)
  const file = path.join(pageDir, ...target.split('/'))
  if (kind === 'site') {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return { ...entry, kind, target, status: 'missing' }
    return { ...entry, kind, target, status: sha1(readFileSync(file)) === entry.uid ? 'same' : 'different' }
  }
  if (!FILE_UID.test(entry.uid)) return { ...entry, kind, target, status: 'listed' }
  // Not served, so the live site cannot give us these bytes: download them (checked against the uid).
  const data = await download(entry.uid)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, data)
  } catch (err) {
    throw new Error(`file ${entry.uid.slice(0, 10)}: cannot be written (${str(field(err, 'code')) ?? 'error'})`)
  }
  return { ...entry, kind, target, status: 'kept' }
}

async function main() {
  const { values } = parseArgs({ options: { host: { type: 'string' }, page: { type: 'string' } } })
  if (!values.host || !values.page) {
    console.error(
      'usage: vercel-check --host <old production host, e.g. my-page.vercel.app> --page <pages/<slug> folder>',
    )
    process.exit(2)
  }
  const token = tokenFromEnv()
  const pageDir = resolveOutsideRepo(values.page)
  if (!existsSync(path.join(pageDir, 'site'))) {
    console.error('the page folder has no site/ (run snapshot first)')
    process.exit(2)
  }
  let report: DeploymentReport
  try {
    report = await checkDeployment({ host: values.host, pageDir, token })
  } catch (err) {
    console.error(`vercel-check failed: ${describeError(err).replaceAll(token, '***')}`)
    process.exit(1)
  }
  const { message, ok } = verdict(report)
  console.log(message)
  if (!ok) process.exitCode = 1
}

/** VERCEL_TOKEN for the CLIs; exits with 2 when it is missing or malformed. */
export function tokenFromEnv(): string {
  const token = process.env.VERCEL_TOKEN?.trim()
  if (!token) {
    console.error('VERCEL_TOKEN is not set (vercel.com/account/tokens: short expiry, revoke after the migration)')
    process.exit(2)
  }
  if (!/^[\x21-\x7e]+$/.test(token)) {
    console.error('VERCEL_TOKEN contains spaces or control characters')
    process.exit(2)
  }
  return token
}

/** The error text the CLI prints: Node file-system errors contain full paths, so only their code is shown. */
export function describeError(err: unknown): string {
  const code = str(field(err, 'code'))
  if (code && str(field(err, 'syscall'))) return `file system error (${code})`
  return err instanceof Error ? err.message : String(err)
}

/** What the CLI prints (counts only) and whether the backup matches the deployment. */
export function verdict(report: DeploymentReport): { message: string; ok: boolean } {
  if (!report.fileTree)
    return {
      message: `${report.deployment.source} deployment: the API has no file tree; compare with the commit in deployment.json`,
      ok: true,
    }
  const s = report.summary
  if (report.build)
    return {
      message:
        `Vercel built this upload: its ${report.entries.length} entries are build inputs, so site/ was not compared ` +
        `(${s.kept} kept in vercel/); see the build settings in deployment.json`,
      ok: false,
    }
  return {
    message:
      `${report.entries.length} deployment entries: ${s.same} same, ${s.different} different, ${s.missing} missing from site/, ` +
      `${s.kept} kept in vercel/, ${s.listed} listed only, ${s.conflict} name conflicts; ` +
      `${report.notInDeployment.length} site files not in the deployment`,
    ok: s.different + s.missing + s.conflict + report.notInDeployment.length === 0,
  }
}

if (isMain(import.meta.url)) await main()
