import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { inCheckout, isInside, REPO_ROOT } from './cli.ts'

const windows = process.platform === 'win32'

/** The 8.3 short spelling of an existing Windows path (the same path when the volume has short names turned off). */
const shortName = (file: string) =>
  spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${file}") do @echo %~sI`], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
  }).stdout.trim()

describe('isInside', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const tempRepo = () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cli-test-'))
    const repo = path.join(dir, 'repo')
    mkdirSync(path.join(repo, 'out'), { recursive: true })
    return repo
  }

  it('compares path segments, not string prefixes, for paths that do not exist yet', () => {
    const repo = tempRepo()
    expect(isInside(repo, repo)).toBe(true)
    expect(isInside(repo, path.join(repo, 'pages', 'new'))).toBe(true)
    expect(isInside(repo, path.join(repo, '..x', 'pages'))).toBe(true)
    expect(isInside(repo, path.join(dir, 'repo-content', 'pages'))).toBe(false)
    expect(isInside(repo, path.join(repo, '..', 'content'))).toBe(false)
  })

  it('follows a link that points into the folder', () => {
    const repo = tempRepo()
    const link = path.join(dir, 'link')
    symlinkSync(path.join(repo, 'out'), link, 'junction') // a junction needs no admin rights on Windows
    expect(isInside(repo, path.join(link, 'pages', 'new'))).toBe(true)
  })

  it.runIf(windows)('sees through letter case and the \\\\?\\ prefix on Windows', () => {
    const repo = tempRepo()
    expect(isInside(repo, path.join(repo.toUpperCase(), 'pages'))).toBe(true)
    expect(isInside(REPO_ROOT, `\\\\?\\${path.join(REPO_ROOT, 'out', 'p1')}`)).toBe(true)
  })

  it.runIf(windows)('sees through 8.3 short names on Windows', (ctx) => {
    const short = shortName(REPO_ROOT)
    if (!short || short.toLowerCase() === REPO_ROOT.toLowerCase()) ctx.skip()
    expect(isInside(REPO_ROOT, path.join(short, 'out', 'p1'))).toBe(true)
  })
})

/** A fake checkout of another branch: `marker` adds this tool's file, otherwise it only has the root package.json. */
const fakeCheckout = (root: string, marker: boolean) => {
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'docs-hub', private: true }))
  if (!marker) return
  mkdirSync(path.join(root, 'tools', 'migrate', 'src'), { recursive: true })
  writeFileSync(path.join(root, 'tools', 'migrate', 'src', 'cli.ts'), '')
}

describe('inCheckout', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finds any docs-hub checkout above a path, such as a worktree or another clone', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cli-test-'))
    const clone = path.join(dir, 'other-clone')
    mkdirSync(path.join(clone, 'tools', 'migrate', 'src'), { recursive: true })
    writeFileSync(path.join(clone, 'tools', 'migrate', 'src', 'cli.ts'), '')
    expect(inCheckout(path.join(clone, 'pages', 'p1'))).toBe(true)
    expect(inCheckout(path.join(clone, '.claude', 'worktrees', 'docs-hub-content', 'pages', 'p1'))).toBe(true)
    expect(inCheckout(path.join(dir, 'docs-hub-content', 'pages', 'p1'))).toBe(false)
  })

  it('also finds checkouts of branches without these tools, such as main, by the root package.json', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cli-test-'))
    fakeCheckout(path.join(dir, 'docs-hub-main'), false)
    expect(inCheckout(path.join(dir, 'docs-hub-main', 'pages', 'p1'))).toBe(true)
    // The content repo may get its own package.json: another name is not a checkout.
    mkdirSync(path.join(dir, 'docs-hub-content'))
    writeFileSync(path.join(dir, 'docs-hub-content', 'package.json'), JSON.stringify({ name: 'docs-hub-content' }))
    expect(inCheckout(path.join(dir, 'docs-hub-content', 'pages', 'p1'))).toBe(false)
  })

  it.runIf(windows)('finds this repository through a UNC path on Windows', (ctx) => {
    const unc = `\\\\localhost\\${REPO_ROOT[0]?.toLowerCase()}$${REPO_ROOT.slice(2)}`
    if (!existsSync(path.join(unc, 'AGENTS.md'))) ctx.skip() // admin shares need an administrator account
    expect(inCheckout(path.join(unc, 'out', 'p1'))).toBe(true)
  })
})

describe('REPO_ROOT', () => {
  it('is this repository, so output folders inside it are refused and the content repo next to it is not', () => {
    expect(existsSync(path.join(REPO_ROOT, 'AGENTS.md'))).toBe(true)
    expect(isInside(REPO_ROOT, path.join(REPO_ROOT, 'tools', 'migrate', 'pages'))).toBe(true)
    expect(isInside(REPO_ROOT, path.join(REPO_ROOT, '..', 'docs-hub-content', 'pages', 'p1'))).toBe(false)
    expect(inCheckout(path.join(REPO_ROOT, '..', 'docs-hub-content', 'pages', 'p1'))).toBe(false)
  })
})

describe('the CLIs', () => {
  // Another docs-hub checkout (a clone or a worktree, here of a branch without these tools) is as public as this one.
  let otherClone: string
  beforeAll(() => {
    otherClone = mkdtempSync(path.join(tmpdir(), 'cli-test-clone-'))
    fakeCheckout(otherClone, false)
  })
  afterAll(() => rmSync(otherClone, { recursive: true, force: true }))

  const run = (script: string, args: string[]) =>
    spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', path.join(REPO_ROOT, 'tools', 'migrate', 'src', script), ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, INIT_CWD: REPO_ROOT, VERCEL_TOKEN: 'placeholder-token' },
        timeout: 60_000,
      },
    )
  const outputs = (name: string) => [
    path.join(REPO_ROOT, `tmp-guard-${name}`),
    path.join(otherClone, 'pages', name),
    ...(windows ? [`\\\\?\\${path.join(REPO_ROOT, `tmp-guard-${name}-prefixed`)}`] : []),
  ]

  it.each([
    ['snapshot.ts', (out: string) => ['--url', 'https://page.example.test/', '--out', out]],
    ['vercel.ts', (out: string) => ['--host', 'page.example.test', '--page', out]],
    ['compare.ts', (out: string) => ['--pages', 'missing.json', '--out', out]],
  ])('%s refuses to write inside this repository and creates nothing', { timeout: 60_000 }, (script, args) => {
    for (const out of outputs(script.replace('.ts', ''))) {
      try {
        const result = run(script, args(out))
        expect(result.status).toBe(2)
        expect(result.stderr).toContain('refusing to write inside the public docs-hub repository')
        expect(existsSync(out)).toBe(false)
      } finally {
        // If the guard ever regresses, do not leave its output in the working tree.
        if (existsSync(out)) rmSync(out, { recursive: true, force: true })
      }
    }
  })
})
