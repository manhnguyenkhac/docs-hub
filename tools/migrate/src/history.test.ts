import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commitMessage, describeReport, importHistory } from './history.ts'
import type { VercelCall } from './vercel.ts'

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
const PROJECT = 'prj_test1'
const CURRENT = { id: 'dpl_current', createdAt: Date.UTC(2026, 11, 7, 8, 22) }

interface FakeDeployment {
  id: string
  createdAt: number
  state?: string
  target?: string
  source?: string
  /** Upload path (without src/) → content. */
  files: Record<string, string>
  projectSettings?: Record<string, string>
}

/** A Vercel API stand-in: answers the list, deployment, file tree and file content endpoints. */
function fakeVercel(deployments: FakeDeployment[], options: { pageSize?: number; corrupt?: string } = {}) {
  const calls: string[] = []
  const pageSize = options.pageSize ?? 100
  const call: VercelCall = async (_label, apiPath) => {
    calls.push(apiPath)
    const url = new URL(apiPath, 'https://api.vercel.test')
    if (url.pathname === '/v6/deployments') {
      expect(url.searchParams.get('projectId')).toBe(PROJECT)
      const until = Number(url.searchParams.get('until') ?? Number.POSITIVE_INFINITY)
      const newestFirst = [...deployments].sort((a, b) => b.createdAt - a.createdAt).filter((d) => d.createdAt < until)
      const page = newestFirst.slice(0, pageSize)
      const last = page.at(-1)
      return {
        deployments: page.map((d) => ({
          uid: d.id,
          createdAt: d.createdAt,
          state: d.state ?? 'READY',
          target: d.target ?? 'production',
          source: d.source ?? 'cli',
        })),
        pagination: { next: newestFirst.length > pageSize && last ? last.createdAt : null },
      }
    }
    const match = /^\/v(\d+)\/deployments\/(dpl_\w+)(\/files(?:\/(\w+))?)?$/.exec(url.pathname)
    const deployment = deployments.find((d) => d.id === match?.[2])
    if (!match || !deployment) throw new Error(`unexpected call ${apiPath}`)
    if (!match[3]) return { id: deployment.id, projectSettings: deployment.projectSettings ?? {} }
    if (!match[4]) {
      return [
        {
          name: 'src',
          type: 'directory',
          children: Object.entries(deployment.files).map(([name, content]) => ({
            name,
            type: 'file',
            uid: sha1(content),
          })),
        },
      ]
    }
    const content = Object.values(deployment.files).find((c) => sha1(c) === match[4])
    if (content === undefined) throw new Error(`unknown file ${match[4]}`)
    return { data: Buffer.from(match[4] === options.corrupt ? `${content}!` : content).toString('base64') }
  }
  return { call, calls }
}

let root: string
let pageDir: string

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const log = (format: string) => git('log', `--format=${format}`, '--', 'pages/trang-thu').split('\n')

function writeFiles(dir: string, files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), content)
  }
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'vercel-history-'))
  pageDir = path.join(root, 'pages', 'trang-thu')
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  // As in the content repo: deployment files are stored byte for byte.
  writeFiles(root, { '.gitattributes': 'pages/*/site/** -text\npages/*/vercel/** -text\n' })
  writeFiles(pageDir, {
    'page.json': '{"title":"Trang thử"}\n',
    'snapshot.json': '{}\n',
    'site/index.html': '<h1>v3</h1>',
    'site/app.js': 'v3()',
    'vercel/vercel.json': '{"current":true}',
    'deployment.json': JSON.stringify({
      projectId: PROJECT,
      deployment: { id: CURRENT.id, createdAt: new Date(CURRENT.createdAt).toISOString() },
      fileTree: true,
    }),
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'feat(pages): back up trang-thu')
  git('switch', '--quiet', '-c', 'history')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const v1 = {
  id: 'dpl_v1',
  createdAt: Date.UTC(2026, 10, 18, 8, 39),
  source: 'drop',
  files: { 'index.html': '<h1>v1</h1>' },
}
const v2 = {
  id: 'dpl_v2',
  createdAt: Date.UTC(2026, 10, 24, 20, 23),
  files: { 'index.html': '<h1>v2</h1>', 'app.js': 'v2()', 'api/state.js': 'export default 1', 'vercel.json': '{}' },
}
const current = {
  ...CURRENT,
  files: { 'index.html': '<h1>v3</h1>', 'app.js': 'v3()', 'vercel.json': '{"current":true}' },
}

// Each case runs dozens of git processes, slow on Windows when the machine is busy.
describe('importHistory', { timeout: 30_000 }, () => {
  it('commits each older deployment with its deploy date and trailers, then restores the current one', async () => {
    const start = git('rev-parse', 'HEAD')
    const { call } = fakeVercel([current, v2, v1])
    const report = await importHistory({ pageDir, call })

    expect(report.versions.map((v) => [v.deployment.id, v.result])).toEqual([
      ['dpl_v1', 'committed'],
      ['dpl_v2', 'committed'],
    ])
    expect(report.restoreCommit).toMatch(/^[0-9a-f]{40}$/)
    // Newest first: restore, v2, v1, the original backup.
    expect(log('%aI|%cI')).toEqual([
      expect.stringMatching(/^\d{4}-/),
      '2026-11-24T20:23:00Z|2026-11-24T20:23:00Z',
      '2026-11-18T08:39:00Z|2026-11-18T08:39:00Z',
      expect.stringMatching(/^\d{4}-/),
    ])
    expect(log('%(trailers:key=Vercel-Deployment,valueonly)').filter(Boolean)).toEqual(['dpl_v2', 'dpl_v1'])
    expect(git('show', 'HEAD~2:pages/trang-thu/site/index.html')).toBe('<h1>v1</h1>')
    // v1 had no app.js: the old version is the deployment's files only.
    expect(() => git('show', 'HEAD~2:pages/trang-thu/site/app.js')).toThrow()
    expect(() => git('show', 'HEAD~2:pages/trang-thu/vercel/vercel.json')).toThrow()
    // Function sources and project config go to vercel/, as vercel-check keeps them.
    expect(git('show', 'HEAD~1:pages/trang-thu/vercel/api/state.js')).toBe('export default 1')
    expect(git('show', 'HEAD~1:pages/trang-thu/vercel/vercel.json')).toBe('{}')
    // The import never touches the page's metadata, and ends exactly where it started.
    expect(
      git('diff', '--stat', start, 'HEAD~1', '--', 'pages/trang-thu/page.json', 'pages/trang-thu/deployment.json'),
    ).toBe('')
    expect(git('diff', '--stat', start, 'HEAD')).toBe('')
    expect(readFileSync(path.join(pageDir, 'vercel', 'vercel.json'), 'utf8')).toBe('{"current":true}')
    expect(git('status', '--porcelain')).toBe('')
  })

  it('skips a redeploy identical to the previous version', async () => {
    const redeploy = { ...v1, id: 'dpl_redeploy', createdAt: v1.createdAt + 60_000, source: 'redeploy' }
    const { call } = fakeVercel([current, redeploy, v1])
    const report = await importHistory({ pageDir, call })
    expect(report.versions.map((v) => v.result)).toEqual(['committed', 'identical'])
    expect(log('%H')).toHaveLength(3)
  })

  it('needs no restore commit when the last older deployment equals the current one', async () => {
    const same = { id: 'dpl_same', createdAt: Date.UTC(2026, 11, 1), files: current.files }
    const report = await importHistory({ pageDir, call: fakeVercel([current, same]).call })
    expect(report.versions.map((v) => v.result)).toEqual(['identical'])
    expect(report.restoreCommit).toBeNull()
    expect(log('%H')).toHaveLength(1)
  })

  it('downloads a file shared by several deployments once', async () => {
    const shared = { ...v1, id: 'dpl_shared', createdAt: v1.createdAt + 1, files: { ...v1.files, 'a.css': 'x' } }
    const { call, calls } = fakeVercel([current, shared, v1])
    await importHistory({ pageDir, call })
    expect(calls.filter((c) => c.endsWith(`/files/${sha1('<h1>v1</h1>')}`))).toHaveLength(1)
  })

  it('ignores deployments that are not READY production deployments older than the current one', async () => {
    const others = [
      { ...v1, id: 'dpl_error', state: 'ERROR' },
      { ...v1, id: 'dpl_preview', target: 'preview' },
      { ...v1, id: 'dpl_newer', createdAt: CURRENT.createdAt + 1 },
    ]
    const report = await importHistory({ pageDir, call: fakeVercel([current, v1, ...others]).call })
    expect(report.versions.map((v) => v.deployment.id)).toEqual(['dpl_v1'])
  })

  it('follows the pagination of the deployment list', async () => {
    const report = await importHistory({ pageDir, call: fakeVercel([current, v2, v1], { pageSize: 1 }).call })
    expect(report.versions.map((v) => v.deployment.id)).toEqual(['dpl_v1', 'dpl_v2'])
  })

  it('skips a deployment Vercel built from sources', async () => {
    const built = { ...v1, projectSettings: { framework: 'vite' } }
    const report = await importHistory({ pageDir, call: fakeVercel([current, built]).call })
    expect(report.built.map((d) => d.id)).toEqual(['dpl_v1'])
    expect(report.versions).toEqual([])
    expect(log('%H')).toHaveLength(1)
  })

  it('does nothing on a second run', async () => {
    const vercel = fakeVercel([current, v2, v1])
    await importHistory({ pageDir, call: vercel.call })
    const head = git('rev-parse', 'HEAD')
    const again = await importHistory({ pageDir, call: vercel.call })
    expect(again).toMatchObject({ alreadyImported: 2, versions: [], restoreCommit: null })
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(describeReport(again)).toEqual(['2 older deployments were imported before'])
  })

  it('plans without writing on a dry run', async () => {
    const report = await importHistory({ pageDir, call: fakeVercel([current, v2, v1]).call, dryRun: true })
    expect(report.versions.map((v) => v.result)).toEqual(['planned', 'planned'])
    expect(log('%H')).toHaveLength(1)
    expect(git('status', '--porcelain')).toBe('')
  })

  it('leaves the repo untouched when a download does not match its SHA-1', async () => {
    const head = git('rev-parse', 'HEAD')
    const { call } = fakeVercel([current, v2, v1], { corrupt: sha1('v2()') })
    await expect(importHistory({ pageDir, call })).rejects.toThrow(/do not match its SHA-1/)
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('status', '--porcelain')).toBe('')
  })

  it('stores CRLF bytes exactly, whatever core.autocrlf says', async () => {
    git('config', 'core.autocrlf', 'true')
    const crlf = { ...v1, files: { 'index.html': '<h1>\r\nv1\r\n</h1>\r\n' } }
    await importHistory({ pageDir, call: fakeVercel([current, crlf]).call })
    const blob = execFileSync('git', ['cat-file', 'blob', 'HEAD~1:pages/trang-thu/site/index.html'], { cwd: root })
    expect(blob.toString()).toBe('<h1>\r\nv1\r\n</h1>\r\n')
  })

  it('refuses a repo that does not store site/ and vercel/ byte for byte', async () => {
    rmSync(path.join(root, '.gitattributes'))
    git('commit', '--quiet', '-am', 'chore: drop attributes')
    await expect(importHistory({ pageDir, call: fakeVercel([current, v1]).call })).rejects.toThrow(/-text/)
  })

  it('imports a Build Output API deployment: static files to site/, the rest to vercel/', async () => {
    const files = { '.vercel/output/config.json': '{"version":3}', '.vercel/output/static/index.html': '<h1>bo</h1>' }
    await importHistory({ pageDir, call: fakeVercel([current, { ...v1, files }]).call })
    expect(git('show', 'HEAD~1:pages/trang-thu/site/index.html')).toBe('<h1>bo</h1>')
    expect(git('show', 'HEAD~1:pages/trang-thu/vercel/.vercel/output/config.json')).toBe('{"version":3}')
  })

  it('leaves out case clashes and git control files, and keeps a malformed source out of the trailers', async () => {
    const odd = {
      ...v1,
      source: 'cli\nVercel-Deployment: dpl_fake',
      files: { 'index.html': 'a', 'INDEX.html': 'b', '.gitignore': '*', 'sub/.gitattributes': '* text' },
    }
    const report = await importHistory({ pageDir, call: fakeVercel([current, odd]).call })
    expect(report.versions[0]?.deployment.skipped).toBe(3)
    expect(git('ls-tree', '-r', '--name-only', 'HEAD~1', '--', 'pages/trang-thu/site')).toBe(
      'pages/trang-thu/site/index.html',
    )
    expect(git('log', '-1', '--format=%(trailers:key=Vercel-Source,valueonly)', 'HEAD~1')).toBe('unknown')
    expect(log('%(trailers:key=Vercel-Deployment,valueonly)').filter(Boolean)).toEqual(['dpl_v1'])
  })

  it('runs git without the Vercel token and names the commit to go back to when a commit fails', async () => {
    // A pre-commit hook that records whether it can see the token, then rejects the commit.
    const hook = path.join(root, '.git', 'hooks', 'pre-commit')
    writeFileSync(hook, '#!/bin/sh\necho "${VERCEL_TOKEN:-absent}" > token-seen.txt\nexit 1\n')
    chmodSync(hook, 0o755)
    const start = git('rev-parse', 'HEAD')
    const saved = process.env.VERCEL_TOKEN
    process.env.VERCEL_TOKEN = 'test-token-value'
    try {
      await expect(importHistory({ pageDir, call: fakeVercel([current, v1]).call })).rejects.toThrow(
        `git commit failed (exit 1); the branch may hold part of the import (undo: git reset --hard ${start})`,
      )
    } finally {
      if (saved === undefined) delete process.env.VERCEL_TOKEN
      else process.env.VERCEL_TOKEN = saved
    }
    expect(readFileSync(path.join(root, 'token-seen.txt'), 'utf8').trim()).toBe('absent')
  })

  it('refuses main, a dirty work tree and a Git deployment', async () => {
    const { call } = fakeVercel([current, v1])
    git('switch', '--quiet', 'main')
    await expect(importHistory({ pageDir, call })).rejects.toThrow(/not on main/)
    git('switch', '--quiet', 'history')
    writeFileSync(path.join(pageDir, 'site', 'index.html'), 'edited')
    await expect(importHistory({ pageDir, call })).rejects.toThrow(/uncommitted changes/)
    git('checkout', '--', '.')
    writeFileSync(path.join(pageDir, 'deployment.json'), JSON.stringify({ fileTree: false }))
    git('commit', '--quiet', '-am', 'chore: git deployment')
    await expect(importHistory({ pageDir, call })).rejects.toThrow(/own repository/)
  })
})

describe('commitMessage', () => {
  it('states the deploy time in UTC and ends with git trailers', () => {
    expect(commitMessage('trang-thu', { id: 'dpl_v1', createdAt: v1.createdAt, source: 'drop' })).toBe(
      [
        'feat(pages): import trang-thu as deployed on 2026-11-18 08:39 UTC',
        '',
        'Older Vercel production deployment, imported with its deploy date (T6.1).',
        '',
        'Vercel-Deployment: dpl_v1',
        'Deployed-At: 2026-11-18T08:39:00.000Z',
        'Vercel-Source: drop',
      ].join('\n'),
    )
  })
})

describe('describeReport', { timeout: 30_000 }, () => {
  it('prints dates, counts and short commit ids, never file names', async () => {
    const report = await importHistory({ pageDir, call: fakeVercel([current, v2, v1]).call })
    const lines = describeReport(report)
    expect(lines[0]).toMatch(/^2026-11-18 08:39 UTC drop: 1 files → commit [0-9a-f]{7}$/)
    expect(lines.at(-1)).toMatch(/^restored the current deployment → commit [0-9a-f]{7}$/)
    expect(lines.join('\n')).not.toMatch(/index\.html|app\.js|state\.js/)
  })
})
