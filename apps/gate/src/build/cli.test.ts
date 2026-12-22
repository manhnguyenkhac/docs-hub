import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type CliIO, runCli } from './cli.ts'

const COMMIT = 'fedcba9876543210fedcba9876543210fedcba98'
const META = { title: 'Trang thử', type: 'runbook', project: 'Dự án A', status: 'active' }
const PAGE = '<!DOCTYPE html><html lang="vi"><head><title>Trang thử</title></head><body></body></html>'

let root: string
let pageDir: string
let outDir: string

function fakeIO(): CliIO & { logs: string[]; errors: string[] } {
  const logs: string[] = []
  const errors: string[] = []
  return { logs, errors, log: (m) => logs.push(m), error: (m) => errors.push(m) }
}

async function makePage(dir: string, meta: unknown, pageJson?: string | Buffer): Promise<void> {
  await mkdir(path.join(dir, 'site'), { recursive: true })
  await writeFile(path.join(dir, 'page.json'), pageJson ?? JSON.stringify(meta))
  await writeFile(path.join(dir, 'site', 'index.html'), PAGE)
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'prepare-site-cli-'))
  pageDir = path.join(root, 'pages', 'trang-thu')
  outDir = path.join(root, 'out')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('runCli', () => {
  it('prepares a page from pages/<slug>', async () => {
    await makePage(pageDir, META)
    const io = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io)).toBe(0)
    expect(io.errors).toEqual([])
    expect(io.logs).toHaveLength(1)
    expect(io.logs[0]).toContain('"trang-thu"')
    expect(io.logs[0]).toContain('1 file HTML')
    const info = JSON.parse(await readFile(path.join(outDir, '__hub', 'page.json'), 'utf8'))
    expect(info).toStrictEqual({ slug: 'trang-thu', commit: COMMIT })
  })

  it('accepts page.json with a UTF-8 BOM', async () => {
    const json = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(META))])
    await makePage(pageDir, META, json)
    const io = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io)).toBe(0)
  })

  it('reports every invalid page.json field and exits 1', async () => {
    await makePage(pageDir, { title: '' })
    const io = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io)).toBe(1)
    const fields = io.errors.filter((line) => line.startsWith('- ')).map((line) => line.slice(2).split(':')[0])
    expect(fields).toEqual(expect.arrayContaining(['title', 'type', 'project', 'status']))
  })

  it('reports an unknown field and a non-object page.json', async () => {
    await makePage(pageDir, { ...META, visibility: 'public' })
    const io = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io)).toBe(1)
    expect(io.errors.some((line) => line.startsWith('- (gốc):'))).toBe(true)

    await writeFile(path.join(pageDir, 'page.json'), '[]')
    const io2 = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io2)).toBe(1)
    expect(io2.errors.some((line) => line.startsWith('- (gốc):'))).toBe(true)
  })

  it('exits 1 on malformed JSON or a missing page.json', async () => {
    await makePage(pageDir, META, '{ "title": ')
    const io = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io)).toBe(1)
    expect(io.errors[0]).toContain('JSON')
    const missing = fakeIO()
    expect(
      await runCli(['--page', path.join(root, 'pages', 'khong-co'), '--commit', COMMIT, '--out', outDir], missing),
    ).toBe(1)
  })

  it('exits 1 when sync is true and --sync-script is missing', async () => {
    await makePage(pageDir, { ...META, sync: true })
    const io = fakeIO()
    expect(await runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir], io)).toBe(1)
    expect(io.errors.join('\n')).toContain('--sync-script')
  })

  it('takes the exclusions from page.json, and refuses a list that sync.js would not take', async () => {
    const script = path.join(root, 'sync.js')
    await writeFile(script, '')
    const run = (io: CliIO) =>
      runCli(['--page', pageDir, '--commit', COMMIT, '--out', outDir, '--sync-script', script], io)
    await makePage(pageDir, { ...META, sync: true, syncExclude: { sessionStorage: ['pin'] } })
    const refused = fakeIO()
    expect(await run(refused)).toBe(1)
    expect(refused.errors.join('\n')).toContain('syncExclude')

    await makePage(pageDir, { ...META, sync: true, syncExclude: { indexedDB: ['khoá'] } })
    expect(await run(fakeIO())).toBe(0)
    expect(await readFile(path.join(outDir, 'index.html'), 'utf8')).toContain(
      '&quot;indexedDB&quot;:[&quot;kho\\u00e1&quot;]}"></script><title>',
    )
  })

  it('exits 1 for a folder name that is not a valid slug', async () => {
    const badDir = path.join(root, 'pages', 'Trang_Thu')
    await makePage(badDir, META)
    const io = fakeIO()
    expect(await runCli(['--page', badDir, '--commit', COMMIT, '--out', outDir], io)).toBe(1)
    expect(io.errors.join('\n')).toContain('Slug')
  })

  it.each([
    [['--page', 'p', '--commit', COMMIT]],
    [['--page', 'p', '--commit', COMMIT, '--out', 'o', '--extra', 'x']],
    [['--page', 'p', '--commit', COMMIT, '--out', 'o', 'positional']],
    [[]],
  ])('exits 2 with usage on missing or unknown flags: %j', async (argv) => {
    const io = fakeIO()
    expect(await runCli(argv, io)).toBe(2)
    expect(io.errors.at(-1)).toContain('--page')
  })

  it('main.ts runs under plain Node', async () => {
    await makePage(pageDir, META)
    const main = fileURLToPath(new URL('./main.ts', import.meta.url))
    const gateDir = path.resolve(path.dirname(main), '..', '..')
    const run = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', main, '--page', pageDir, '--commit', COMMIT, '--out', outDir],
      { cwd: gateDir, encoding: 'utf8', timeout: 20_000, env: { ...process.env, INIT_CWD: gateDir } },
    )
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    const info = JSON.parse(await readFile(path.join(outDir, '__hub', 'page.json'), 'utf8'))
    expect(info.slug).toBe('trang-thu')
  })
})
