// Imports the older production deployments that Vercel still keeps for a page into the content repo: one commit per
// deployment, dated when it was deployed (T6.1, D-10, D-46). Run it on a branch of the content repo:
//   npm run vercel-history -w @docs-hub/migrate -- --page ../docs-hub-content/pages/<slug> [--dry-run]
//
// - Reads the project and the current deployment from <page>/deployment.json (written by vercel-check). Git
//   deployments are refused: their history is in their own repository.
// - Downloads every file tree first (each file checked against its SHA-1 uid, a file shared by several deployments
//   fetched once), then commits: older deployments in date order, skipping one identical to the previous commit, and
//   a last commit that puts site/ and vercel/ back exactly as they were. deployment.json, snapshot.json and page.json
//   are never changed.
// - The commits come after the current HEAD (no history rewrite, no force push). Each carries the trailers
//   `Vercel-Deployment: dpl_…` and `Deployed-At:`; deployments already imported (found by trailer in the page's
//   history) are skipped, so running it again is safe.
// - Needs VERCEL_TOKEN (see vercel.ts). Prints dates, counts and commit ids only: file names stay in the content repo.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { isMain, resolveOutsideRepo } from './cli.ts'
import {
  classify,
  DEPLOYMENT_ID,
  describeError,
  downloadFile,
  FILE_UID,
  field,
  flattenTree,
  OUTPUT,
  PROJECT_ID,
  str,
  tokenFromEnv,
  type VercelCall,
  vercelApi,
} from './vercel.ts'

/** The folders of a page that hold deployment files; everything else in the page folder is left alone. */
const DEPLOYMENT_DIRS = ['site', 'vercel'] as const
const PROTECTED_BRANCHES = new Set(['main', 'master'])
const MAX_LIST_PAGES = 20
const SOURCE = /^[a-z0-9._-]{1,40}$/i
/** Git control files are never written from a deployment: they would change what `git add` records. */
const GIT_CONTROL = new Set(['.gitignore', '.gitattributes', '.gitmodules'])

export interface OldDeployment {
  id: string
  /** Epoch ms. */
  createdAt: number
  source: string | null
}

export interface FetchedVersion extends OldDeployment {
  /** Path in the page folder (site/… or vercel/…) → bytes. */
  files: Map<string, Buffer>
  /** Uploaded files left out: a name that cannot be stored safely, or one that clashes with another by letter case. */
  skipped: number
}

export type VersionOutcome =
  | { deployment: FetchedVersion; result: 'committed'; commit: string }
  | { deployment: FetchedVersion; result: 'identical' }
  | { deployment: FetchedVersion; result: 'planned' }

export interface HistoryReport {
  /** Older deployments that were already imported earlier and were skipped. */
  alreadyImported: number
  /** Deployments that Vercel built from sources: their served files are not in the file tree, so they are skipped. */
  built: OldDeployment[]
  versions: VersionOutcome[]
  /** The commit that put site/ and vercel/ back to the current deployment, if one was needed. */
  restoreCommit: string | null
}

export interface ImportOptions {
  pageDir: string
  call: VercelCall
  dryRun?: boolean
}

interface CurrentDeployment {
  projectId: string
  id: string
  createdAt: number
}

function readCurrent(pageDir: string): CurrentDeployment {
  let report: unknown
  try {
    report = JSON.parse(readFileSync(path.join(pageDir, 'deployment.json'), 'utf8'))
  } catch {
    throw new Error('the page folder has no readable deployment.json (run vercel-check first)')
  }
  if (field(report, 'fileTree') !== true) {
    throw new Error('the current deployment has no file tree (a Git deployment): its history is in its own repository')
  }
  const projectId = str(field(report, 'projectId'))
  const id = str(field(report, 'deployment', 'id'))
  const createdAt = Date.parse(str(field(report, 'deployment', 'createdAt')) ?? '')
  if (!projectId || !PROJECT_ID.test(projectId) || !id || !DEPLOYMENT_ID.test(id) || Number.isNaN(createdAt)) {
    throw new Error('deployment.json has no valid project id, deployment id and date (run vercel-check again)')
  }
  return { projectId, id, createdAt }
}

/** READY production deployments of the project that are older than the current one, oldest first. */
export async function listOlderDeployments(call: VercelCall, current: CurrentDeployment): Promise<OldDeployment[]> {
  const found: OldDeployment[] = []
  // Start below the current deployment; anything at or after it is filtered out again below.
  let until = current.createdAt
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const query = `projectId=${current.projectId}&target=production&limit=100&until=${until}`
    const res = await call('deployments', `/v6/deployments?${query}`)
    const list = field(res, 'deployments')
    if (!Array.isArray(list)) throw new Error('Vercel API deployments: expected a list')
    for (const d of list) {
      const id = str(field(d, 'uid'))
      const createdAt = field(d, 'createdAt')
      if (!id || !DEPLOYMENT_ID.test(id) || typeof createdAt !== 'number') {
        throw new Error('Vercel API deployments: malformed entry')
      }
      const state = str(field(d, 'state')) ?? str(field(d, 'readyState'))
      if (state !== 'READY' || str(field(d, 'target')) !== 'production') continue
      if (id === current.id || createdAt >= current.createdAt) continue
      // `source` goes into a commit trailer and the console: only a plain word (cli, drop, redeploy…) is kept.
      const source = str(field(d, 'source'))
      found.push({ id, createdAt, source: source && SOURCE.test(source) ? source : null })
    }
    const next = field(res, 'pagination', 'next')
    if (typeof next !== 'number') return found.sort((a, b) => a.createdAt - b.createdAt)
    until = next
  }
  throw new Error(`Vercel API deployments: more than ${MAX_LIST_PAGES} pages`)
}

/** Downloads the files of one deployment; null when Vercel built it (the served files are not in the tree). */
export async function fetchVersion(
  call: VercelCall,
  deployment: OldDeployment,
  cache: Map<string, Buffer>,
): Promise<FetchedVersion | null> {
  const d = await call('deployment', `/v13/deployments/${deployment.id}`)
  const entries = flattenTree(await call('file tree', `/v6/deployments/${deployment.id}/files`))
  const buildOutputApi = entries.some((e) => e.path === `src/${OUTPUT}config.json`)
  const built =
    !buildOutputApi &&
    ['framework', 'buildCommand', 'outputDirectory'].some((key) => str(field(d, 'projectSettings', key)))
  if (built) return null
  const files = new Map<string, Buffer>()
  const claimed = new Set<string>()
  let skipped = 0
  for (const entry of entries) {
    // Functions and directories have no bytes to keep.
    if (entry.type !== 'file' || !entry.uid) continue
    const { kind, target } = classify(entry.path, buildOutputApi)
    if (!target || !FILE_UID.test(entry.uid)) {
      if (kind === 'site' || target) skipped++
      continue
    }
    if (target.split('/').some((segment) => GIT_CONTROL.has(segment.toLowerCase()))) {
      skipped++
      continue
    }
    // Names that differ only by case or Unicode form are one file on Windows and macOS: keep the first.
    const key = target.normalize('NFC').toUpperCase().toLowerCase()
    if (claimed.has(key)) {
      skipped++
      continue
    }
    claimed.add(key)
    let bytes = cache.get(entry.uid)
    if (!bytes) {
      bytes = await downloadFile(call, deployment.id, entry.uid)
      cache.set(entry.uid, bytes)
    }
    files.set(target, bytes)
  }
  return { ...deployment, files, skipped }
}

/**
 * Environment for git: never the Vercel token (hooks and drivers of the content repo run with it), and line endings
 * left alone whatever the user's config says (the bytes were checked against their SHA-1).
 */
function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { VERCEL_TOKEN: _token, ...env } = process.env
  return { ...env, ...extra }
}
const GIT_CONFIG = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false']

/** Runs git; a failure names the subcommand and exit status only (git's own message may contain file names). */
function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  try {
    return execFileSync('git', [...GIT_CONFIG, ...args], {
      cwd,
      encoding: 'utf8',
      env: gitEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (err) {
    throw new Error(`git ${args[0]} failed (exit ${String(field(err, 'status') ?? 'unknown')})`)
  }
}

/** Exit status of a git command run only for its status (0 = no difference, 1 = difference). */
function gitStatus(cwd: string, args: string[]): number {
  const { status } = spawnSync('git', [...GIT_CONFIG, ...args], { cwd, env: gitEnv(), stdio: 'ignore' })
  if (status !== 0 && status !== 1) throw new Error(`git ${args[0]} failed (exit ${String(status)})`)
  return status
}

/** True when the index differs from HEAD for the path. */
const hasStagedChanges = (cwd: string, rel: string) => gitStatus(cwd, ['diff', '--cached', '--quiet', '--', rel]) === 1

function clearDeploymentDirs(pageDir: string) {
  for (const dir of DEPLOYMENT_DIRS) rmSync(path.join(pageDir, dir), { recursive: true, force: true })
}

function writeVersion(pageDir: string, files: Map<string, Buffer>) {
  clearDeploymentDirs(pageDir)
  for (const [target, bytes] of files) {
    const file = path.join(pageDir, ...target.split('/'))
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
}

const utcMinute = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`

export function commitMessage(slug: string, version: OldDeployment): string {
  return [
    `feat(pages): import ${slug} as deployed on ${utcMinute(version.createdAt)}`,
    '',
    'Older Vercel production deployment, imported with its deploy date (T6.1).',
    '',
    `Vercel-Deployment: ${version.id}`,
    `Deployed-At: ${new Date(version.createdAt).toISOString()}`,
    `Vercel-Source: ${version.source ?? 'unknown'}`,
  ].join('\n')
}

export async function importHistory({ pageDir, call, dryRun = false }: ImportOptions): Promise<HistoryReport> {
  const current = readCurrent(pageDir)
  const root = git(pageDir, ['rev-parse', '--show-toplevel'])
  const rel = path.relative(root, pageDir).split(path.sep).join('/')
  if (!rel || rel.startsWith('..')) throw new Error('the page folder must be inside the content repo')
  const slug = path.basename(pageDir)
  const branch = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv(),
  })
  if (branch.status !== 0) throw new Error('the content repo is not on a branch')
  if (PROTECTED_BRANCHES.has(branch.stdout.trim())) {
    throw new Error('run this on a new branch of the content repo, not on main')
  }
  if (git(root, ['status', '--porcelain'])) throw new Error('the content repo has uncommitted changes')
  // Git must store the deployment files byte for byte (.gitattributes `-text`), or the commits would not hold the
  // bytes whose SHA-1 was checked.
  const probes = DEPLOYMENT_DIRS.map((dir) => `${rel}/${dir}/probe.html`)
  const attributes = git(root, ['check-attr', 'text', '--', ...probes]).split('\n')
  if (attributes.length !== probes.length || !attributes.every((line) => line.endsWith(': text: unset'))) {
    throw new Error('mark pages/*/site/** and pages/*/vercel/** as -text in .gitattributes first')
  }

  const imported = new Set(
    git(root, ['log', '--format=%(trailers:key=Vercel-Deployment,valueonly)', '--', rel]).split(/\s+/).filter(Boolean),
  )
  const older = await listOlderDeployments(call, current)
  const todo = older.filter((d) => !imported.has(d.id))
  const report: HistoryReport = {
    alreadyImported: older.length - todo.length,
    built: [],
    versions: [],
    restoreCommit: null,
  }

  // Download everything before touching the work tree: a network error leaves the repo as it was.
  const cache = new Map<string, Buffer>()
  const fetched: FetchedVersion[] = []
  for (const deployment of todo) {
    const version = await fetchVersion(call, deployment, cache)
    if (version) fetched.push(version)
    else report.built.push(deployment)
  }
  if (dryRun || fetched.length === 0) {
    report.versions = fetched.map((deployment) => ({ deployment, result: 'planned' }))
    return report
  }

  const start = git(root, ['rev-parse', 'HEAD'])
  try {
    for (const version of fetched) {
      writeVersion(pageDir, version.files)
      git(root, ['add', '-A', '--', rel])
      if (!hasStagedChanges(root, rel)) {
        report.versions.push({ deployment: version, result: 'identical' })
        continue
      }
      const date = `@${Math.floor(version.createdAt / 1000)} +0000`
      git(root, ['commit', '--quiet', '-m', commitMessage(slug, version)], {
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      })
      report.versions.push({ deployment: version, result: 'committed', commit: git(root, ['rev-parse', 'HEAD']) })
    }

    // Back to the current deployment: drop what the old versions wrote, then take site/ and vercel/ from the start.
    clearDeploymentDirs(pageDir)
    git(root, ['checkout', start, '--', rel])
    git(root, ['add', '-A', '--', rel])
    if (hasStagedChanges(root, rel)) {
      git(root, ['commit', '--quiet', '-m', restoreMessage(slug)])
      report.restoreCommit = git(root, ['rev-parse', 'HEAD'])
    }
    if (gitStatus(root, ['diff', '--quiet', start, 'HEAD', '--', rel]) !== 0) {
      throw new Error('the page folder does not match the current deployment after the import')
    }
  } catch (err) {
    // Nothing is undone automatically: the person running the tool decides, with the exact commit to go back to.
    throw new Error(`${describeError(err)}; the branch may hold part of the import (undo: git reset --hard ${start})`)
  }
  return report
}

/** The restore commit has no trailers: it is not a deployment, the backup commit already holds this version. */
function restoreMessage(slug: string): string {
  return [
    `feat(pages): restore ${slug} to the current Vercel deployment`,
    '',
    'Puts site/ and vercel/ back after the history import (T6.1).',
  ].join('\n')
}

/** What the CLI prints: dates, counts and commit ids, never file names. */
export function describeReport(report: HistoryReport): string[] {
  const lines = report.versions.map(({ deployment, ...outcome }) => {
    const head = `${utcMinute(deployment.createdAt)} ${deployment.source ?? 'unknown'}: ${deployment.files.size} files`
    const skipped = deployment.skipped ? `, ${deployment.skipped} left out` : ''
    if (outcome.result === 'committed') return `${head}${skipped} → commit ${outcome.commit.slice(0, 7)}`
    if (outcome.result === 'identical') return `${head}${skipped} → same as the previous version, no commit`
    return `${head}${skipped} → would be imported`
  })
  for (const d of report.built)
    lines.push(`${utcMinute(d.createdAt)} ${d.source ?? 'unknown'}: built by Vercel, skipped`)
  if (report.alreadyImported) lines.push(`${report.alreadyImported} older deployments were imported before`)
  if (report.restoreCommit) lines.push(`restored the current deployment → commit ${report.restoreCommit.slice(0, 7)}`)
  if (lines.length === 0) lines.push('no older deployments to import')
  return lines
}

async function main() {
  const { values } = parseArgs({ options: { page: { type: 'string' }, 'dry-run': { type: 'boolean' } } })
  if (!values.page) {
    console.error('usage: vercel-history --page <pages/<slug> folder of the content repo> [--dry-run]')
    process.exit(2)
  }
  const token = tokenFromEnv()
  const pageDir = resolveOutsideRepo(values.page)
  if (!existsSync(path.join(pageDir, 'site'))) {
    console.error('the page folder has no site/ (run snapshot first)')
    process.exit(2)
  }
  try {
    const report = await importHistory({ pageDir, call: vercelApi(token), dryRun: values['dry-run'] ?? false })
    for (const line of describeReport(report)) console.log(line)
  } catch (err) {
    console.error(`vercel-history failed: ${describeError(err).replaceAll(token, '***')}`)
    process.exit(1)
  }
}

if (isMain(import.meta.url)) await main()
