import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkDeployment, classify, type DeploymentReport, describeError, flattenTree, verdict } from './vercel.ts'

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
const base64 = (s: string) => Buffer.from(s).toString('base64')
const TOKEN = 'test-token-value'

describe('flattenTree', () => {
  it('lists every entry with its full path, files and functions alike', () => {
    const tree = [
      {
        name: 'src',
        type: 'directory',
        children: [
          { name: 'index.html', type: 'file', uid: 'a' },
          { name: 'img', type: 'directory', children: [{ name: 'logo.png', type: 'file', uid: 'b' }] },
        ],
      },
      { name: 'out', type: 'directory', children: [{ name: 'state', type: 'lambda', uid: 'fn' }] },
    ]
    expect(flattenTree(tree)).toEqual([
      { path: 'src/index.html', type: 'file', uid: 'a' },
      { path: 'src/img/logo.png', type: 'file', uid: 'b' },
      { path: 'out/state', type: 'lambda', uid: 'fn' },
    ])
  })

  it('rejects a response that is not a file tree', () => {
    expect(() => flattenTree({ error: { code: 'x' } })).toThrow(/file tree/)
    expect(() => flattenTree([{ name: 'a' }])).toThrow(/file tree/)
  })
})

describe('classify', () => {
  it('treats uploaded files as served, except function sources and project config', () => {
    expect(classify('src/index.html', false)).toEqual({ kind: 'site', target: 'site/index.html' })
    expect(classify('src/img/a b.png', false)).toEqual({ kind: 'site', target: 'site/img/a b.png' })
    expect(classify('src/api/state.js', false)).toEqual({ kind: 'function', target: 'vercel/api/state.js' })
    expect(classify('src/package.json', false)).toEqual({ kind: 'config', target: 'vercel/package.json' })
    expect(classify('src/vercel.json', false)).toEqual({ kind: 'config', target: 'vercel/vercel.json' })
  })

  it('serves only the static folder of a Build Output API upload', () => {
    expect(classify('src/.vercel/output/static/guide (1).html', true)).toEqual({
      kind: 'site',
      target: 'site/guide (1).html',
    })
    expect(classify('src/.vercel/output/config.json', true)).toEqual({
      kind: 'config',
      target: 'vercel/.vercel/output/config.json',
    })
    expect(classify('src/.vercel/output/functions/api.func/index.js', true)).toEqual({
      kind: 'function',
      target: 'vercel/.vercel/output/functions/api.func/index.js',
    })
  })

  it('gives no target to build outputs or unsafe names; an unsafe name the host serves is a site file', () => {
    expect(classify('out/api/state', false)).toEqual({ kind: 'unknown' })
    // Served, but site/ cannot hold it under that name: checkDeployment reports it as missing.
    expect(classify('src/../evil.js', false)).toEqual({ kind: 'site' })
    expect(classify('src/aux.html', false)).toEqual({ kind: 'site' })
    expect(classify('src/.vercel/output/static/../../../x.js', true)).toEqual({ kind: 'site' })
    // Not served: only listed.
    expect(classify('src/api/con.js', false)).toEqual({ kind: 'unknown' })
    expect(classify('src/.vercel/output/functions/nul.func/index.js', true)).toEqual({ kind: 'unknown' })
  })
})

describe('checkDeployment', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const page = (files: Record<string, string>) => {
    dir = mkdtempSync(path.join(tmpdir(), 'vercel-test-'))
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), body)
    }
    return dir
  }

  /**
   * Fake api.vercel.com: JSON per pathname (or a ready Response), 404 otherwise. Records where each request went,
   * its auth header and its redirect mode.
   */
  const fakeApi = (routes: Record<string, unknown>) => {
    const calls: { host: string; path: string; auth: string | null; redirect?: RequestRedirect }[] = []
    const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({
        host: url.host,
        path: url.pathname,
        auth: new Headers(init?.headers).get('authorization'),
        redirect: init?.redirect,
      })
      const body = url.host === 'api.vercel.com' ? routes[url.pathname] : undefined
      if (body instanceof Response) return body
      return body === undefined
        ? new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }), { status: 404 })
        : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    return { calls, fetchImpl }
  }

  const file = (name: string, content: string) => ({ name, type: 'file', uid: sha1(content) })
  const folder = (name: string, children: unknown[]) => ({ name, type: 'directory', children })
  /** API routes of a production upload: alias, deployment, file tree and the downloadable files. */
  const upload = (tree: unknown[], downloads: string[], deployment: Record<string, unknown> = {}) => ({
    '/v4/aliases/demo.example.test': { deploymentId: 'dpl_1', projectId: 'prj_1' },
    '/v13/deployments/dpl_1': {
      id: 'dpl_1',
      url: 'demo-abc123.example.test',
      source: 'cli',
      target: 'production',
      createdAt: Date.UTC(2020, 0, 2, 3, 4),
      projectId: 'prj_1',
      ...deployment,
    },
    '/v6/deployments/dpl_1/files': tree,
    ...Object.fromEntries(downloads.map((d) => [`/v8/deployments/dpl_1/files/${sha1(d)}`, { data: base64(d) }])),
  })

  const STATE_JS = 'export default {}'
  const CONFIG = '{"cleanUrls":true}'
  const uploaded = (overrides: Record<string, unknown> = {}) => ({
    ...upload(
      [
        folder('src', [
          file('index.html', '<h1>hi</h1>'),
          file('tools.html', 'tools'),
          folder('img', [file('a.png', 'new')]),
          folder('api', [file('state.js', STATE_JS)]),
          file('vercel.json', CONFIG),
        ]),
        folder('out', [{ name: 'state', type: 'lambda', uid: 'fn_1' }]),
      ],
      [STATE_JS, CONFIG],
    ),
    ...overrides,
  })
  const statusOf = (report: Awaited<ReturnType<typeof checkDeployment>>) =>
    Object.fromEntries(report.entries.map((e) => [e.path, [e.kind, e.status, e.target]]))

  it('compares served files by SHA-1, keeps config and function sources, and writes deployment.json', async () => {
    const pageDir = page({ 'site/index.html': '<h1>hi</h1>', 'site/img/a.png': 'old', 'site/stray.txt': 'x' })
    const { calls, fetchImpl } = fakeApi(uploaded())

    const report = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl })

    expect(statusOf(report)).toEqual({
      'src/index.html': ['site', 'same', 'site/index.html'],
      'src/tools.html': ['site', 'missing', 'site/tools.html'],
      'src/img/a.png': ['site', 'different', 'site/img/a.png'],
      'src/api/state.js': ['function', 'kept', 'vercel/api/state.js'],
      'src/vercel.json': ['config', 'kept', 'vercel/vercel.json'],
      'out/state': ['function', 'listed', undefined],
    })
    expect(report.summary).toEqual({ same: 1, different: 1, missing: 1, kept: 2, listed: 1, conflict: 0 })
    expect(report.notInDeployment).toEqual(['stray.txt'])
    expect(report.fileTree).toBe(true)
    expect(report.build).toBeUndefined()
    expect(report.deployment).toEqual({
      id: 'dpl_1',
      url: 'demo-abc123.example.test',
      source: 'cli',
      target: 'production',
      createdAt: '2020-01-02T03:04:00.000Z',
    })
    expect(readFileSync(path.join(pageDir, 'vercel/api/state.js'), 'utf8')).toBe(STATE_JS)
    expect(readFileSync(path.join(pageDir, 'vercel/vercel.json'), 'utf8')).toBe(CONFIG)
    expect(JSON.parse(readFileSync(path.join(pageDir, 'deployment.json'), 'utf8'))).toEqual(report)
    // Served files are compared locally, never downloaded. The token only goes to api.vercel.com: no redirects.
    expect(calls.filter((c) => c.path.includes('/files/')).length).toBe(2)
    expect(calls.every((c) => c.host === 'api.vercel.com' && c.redirect === 'error')).toBe(true)
    expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true)
  })

  it('gives the same result when run again', async () => {
    const pageDir = page({ 'site/index.html': '<h1>hi</h1>', 'site/img/a.png': 'old' })
    const { fetchImpl } = fakeApi(uploaded())
    const { checkedAt: _first, ...first } = await checkDeployment({
      host: 'demo.example.test',
      pageDir,
      token: TOKEN,
      fetchImpl,
    })

    const { checkedAt: _second, ...second } = await checkDeployment({
      host: 'demo.example.test',
      pageDir,
      token: TOKEN,
      fetchImpl,
    })

    expect(second).toEqual(first)
    expect(readFileSync(path.join(pageDir, 'vercel/api/state.js'), 'utf8')).toBe(STATE_JS)
  })

  it('compares only the static folder of a Build Output API upload and keeps the rest', async () => {
    const pageDir = page({ 'site/index.html': '<h1>guide</h1>' })
    const OUTPUT_CONFIG = '{"version":3}'
    const FUNCTION = 'export const GET = () => {}'
    const { fetchImpl } = fakeApi(
      upload(
        [
          folder('src', [
            folder('.vercel', [
              folder('output', [
                file('config.json', OUTPUT_CONFIG),
                folder('static', [file('index.html', '<h1>guide</h1>'), file('guide (1).html', '<h1>guide</h1>')]),
                folder('functions', [folder('api.func', [file('index.js', FUNCTION)])]),
              ]),
            ]),
          ]),
        ],
        [OUTPUT_CONFIG, FUNCTION],
        { source: 'drop' },
      ),
    )

    const report = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl })

    expect(statusOf(report)).toEqual({
      'src/.vercel/output/config.json': ['config', 'kept', 'vercel/.vercel/output/config.json'],
      'src/.vercel/output/static/index.html': ['site', 'same', 'site/index.html'],
      'src/.vercel/output/static/guide (1).html': ['site', 'missing', 'site/guide (1).html'],
      'src/.vercel/output/functions/api.func/index.js': [
        'function',
        'kept',
        'vercel/.vercel/output/functions/api.func/index.js',
      ],
    })
    expect(report.notInDeployment).toEqual([])
    expect(readFileSync(path.join(pageDir, 'vercel/.vercel/output/config.json'), 'utf8')).toBe(OUTPUT_CONFIG)
  })

  it('does not compare an upload that Vercel built, whose files are build inputs', async () => {
    const pageDir = page({ 'site/index.html': '<h1>built</h1>', 'site/assets/app.js': 'bundle' })
    const PACKAGE = '{"scripts":{"build":"vite build"}}'
    const settings = { framework: 'vite', buildCommand: 'vite build', outputDirectory: 'dist' }
    const { fetchImpl } = fakeApi(
      upload(
        [
          folder('src', [
            file('index.html', '<div id="app"></div>'),
            file('main.ts', 'app()'),
            file('package.json', PACKAGE),
          ]),
        ],
        [PACKAGE],
        { projectSettings: settings },
      ),
    )

    const report = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl })

    expect(report.build).toEqual(settings)
    expect(statusOf(report)).toEqual({
      'src/index.html': ['unknown', 'listed', undefined],
      'src/main.ts': ['unknown', 'listed', undefined],
      'src/package.json': ['config', 'kept', 'vercel/package.json'],
    })
    expect(report.notInDeployment).toEqual([])
  })

  it('reports unsafe served names as missing, lists odd uids and clashing names, and writes none of them', async () => {
    const pageDir = page({ 'site/index.html': '<h1>hi</h1>' })
    const { calls, fetchImpl } = fakeApi(
      upload(
        [
          folder('src', [
            file('index.html', '<h1>hi</h1>'),
            file('../evil.js', 'evil'),
            folder('api', [
              file('State.js', STATE_JS),
              file('state.js', 'other'),
              file('caf\u00e9.js', 'nfc'),
              file('cafe\u0301.js', 'nfd'),
              { name: 'raw.js', type: 'file', uid: '../../v2/user' },
            ]),
          ]),
        ],
        [STATE_JS, 'nfc'],
      ),
    )

    const report = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl })

    expect(statusOf(report)).toEqual({
      'src/index.html': ['site', 'same', 'site/index.html'],
      'src/../evil.js': ['site', 'missing', undefined],
      'src/api/State.js': ['function', 'kept', 'vercel/api/State.js'],
      'src/api/state.js': ['function', 'conflict', 'vercel/api/state.js'],
      'src/api/caf\u00e9.js': ['function', 'kept', 'vercel/api/caf\u00e9.js'],
      'src/api/cafe\u0301.js': ['function', 'conflict', 'vercel/api/cafe\u0301.js'],
      'src/api/raw.js': ['function', 'listed', 'vercel/api/raw.js'],
    })
    expect(report.summary.conflict).toBe(2)
    expect(report.summary.missing).toBe(1)
    expect(verdict(report).ok).toBe(false)
    expect(readFileSync(path.join(pageDir, 'vercel/api/State.js'), 'utf8')).toBe(STATE_JS)
    expect(existsSync(path.join(pageDir, '..', 'evil.js'))).toBe(false)
    expect(existsSync(path.join(pageDir, 'evil.js'))).toBe(false)
    // Only the two kept files were downloaded: no request for a conflict, the unsafe path or the odd uid.
    expect(calls.filter((c) => c.path.includes('/files/')).map((c) => c.path.split('/').pop())).toEqual([
      sha1(STATE_JS),
      sha1('nfc'),
    ])
  })

  it('re-checks kept files on disk, so two names that are one file (short names, links) are not both kept', async () => {
    // A hard link stands in for any file-system alias the name check cannot see, such as an 8.3 short name.
    const pageDir = page({ 'site/index.html': '<h1>hi</h1>', 'vercel/api/a.js': 'old' })
    linkSync(path.join(pageDir, 'vercel/api/a.js'), path.join(pageDir, 'vercel/api/b.js'))
    const { fetchImpl } = fakeApi(
      upload(
        [folder('src', [file('index.html', '<h1>hi</h1>'), folder('api', [file('a.js', 'A'), file('b.js', 'B')])])],
        ['A', 'B'],
      ),
    )

    const report = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl })

    expect(statusOf(report)).toMatchObject({
      'src/api/a.js': ['function', 'conflict', 'vercel/api/a.js'],
      'src/api/b.js': ['function', 'kept', 'vercel/api/b.js'],
    })
    expect(report.summary).toMatchObject({ kept: 1, conflict: 1 })
    expect(verdict(report).ok).toBe(false)
  })

  it('refuses a downloaded file whose bytes do not match the file tree, without naming the file', async () => {
    const pageDir = page({ 'site/index.html': '<h1>hi</h1>' })
    const { fetchImpl } = fakeApi(
      uploaded({ [`/v8/deployments/dpl_1/files/${sha1(STATE_JS)}`]: { data: base64('x') } }),
    )

    const error = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl }).catch(
      (e: Error) => e,
    )
    expect(String(error)).toMatch(/^Error: file [0-9a-f]{10}: downloaded bytes do not match its SHA-1$/)
    expect(existsSync(path.join(pageDir, 'vercel/api/state.js'))).toBe(false)
  })

  it('records the repository and commit of a Git deployment, which has no file tree', async () => {
    const pageDir = page({ 'site/index.html': '<h1>app</h1>' })
    const { calls, fetchImpl } = fakeApi({
      '/v4/aliases/app.example.test': { deploymentId: 'dpl_2', projectId: 'prj_2' },
      '/v13/deployments/dpl_2': {
        id: 'dpl_2',
        source: 'git',
        target: 'production',
        createdAt: Date.UTC(2020, 1, 3),
        projectId: 'prj_2',
        gitSource: { type: 'github', ref: 'main', sha: 'abc123' },
        meta: { githubCommitOrg: 'owner', githubCommitRepo: 'app' },
        projectSettings: { framework: 'svelte', buildCommand: 'npm run build', outputDirectory: 'build' },
      },
      '/v9/projects/prj_2': { rootDirectory: 'frontend' },
    })

    const report = await checkDeployment({ host: 'app.example.test', pageDir, token: TOKEN, fetchImpl })

    expect(report.fileTree).toBe(false)
    expect(report.git).toEqual({
      repo: 'owner/app',
      ref: 'main',
      sha: 'abc123',
      rootDirectory: 'frontend',
      framework: 'svelte',
      buildCommand: 'npm run build',
      outputDirectory: 'build',
    })
    expect(report.entries).toEqual([])
    expect(calls.some((c) => c.path.endsWith('/files'))).toBe(false)
  })

  it('refuses an invalid host or deployment id before using it in an API path', async () => {
    const pageDir = page({})
    const bad = fakeApi(uploaded())
    await expect(
      checkDeployment({ host: 'demo.example.test/../v2', pageDir, token: TOKEN, fetchImpl: bad.fetchImpl }),
    ).rejects.toThrow(/invalid --host/)
    expect(bad.calls).toEqual([])

    const odd = fakeApi(uploaded({ '/v4/aliases/demo.example.test': { deploymentId: '../v2/user' } }))
    await expect(
      checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl: odd.fetchImpl }),
    ).rejects.toThrow(/no valid deployment id/)
    expect(odd.calls.map((c) => c.path)).toEqual(['/v4/aliases/demo.example.test'])
  })

  it("reports Vercel's error code and HTTP status without the token", async () => {
    const pageDir = page({})
    const { fetchImpl } = fakeApi({})

    const error = await checkDeployment({ host: 'gone.example.test', pageDir, token: TOKEN, fetchImpl }).catch(
      (e: Error) => e,
    )
    expect(String(error)).toMatch(/alias: HTTP 404 \(not_found: Not found\)/)
    expect(String(error)).not.toContain(TOKEN)
  })

  it('never repeats the message of a failed request, which can contain the token', async () => {
    const pageDir = page({})
    const fetchImpl = (async (_input: URL | RequestInfo, init?: RequestInit) => {
      throw new TypeError(`invalid header value: ${new Headers(init?.headers).get('authorization')}`)
    }) as typeof fetch

    const error = await checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl }).catch(
      (e: Error) => e,
    )
    expect(String(error)).toBe('Error: Vercel API alias: request failed (TypeError)')
  })

  it('rejects an answer that is not JSON', async () => {
    const pageDir = page({})
    const { fetchImpl } = fakeApi({ '/v4/aliases/demo.example.test': new Response('<html>proxy</html>') })

    await expect(checkDeployment({ host: 'demo.example.test', pageDir, token: TOKEN, fetchImpl })).rejects.toThrow(
      /alias: the response is not JSON/,
    )
  })
})

describe('verdict', () => {
  const report = (overrides: Partial<DeploymentReport> = {}, summary: Partial<DeploymentReport['summary']> = {}) =>
    ({
      checkedAt: '2020-01-02T03:04:00.000Z',
      host: 'demo.example.test',
      projectId: 'prj_1',
      deployment: { id: 'dpl_1', url: null, source: 'cli', target: 'production', createdAt: null },
      fileTree: true,
      entries: [],
      notInDeployment: [],
      ...overrides,
      summary: { same: 2, different: 0, missing: 0, kept: 1, listed: 0, conflict: 0, ...summary },
    }) satisfies DeploymentReport

  it('passes a backup that matches the deployment and prints counts only', () => {
    expect(verdict(report())).toEqual({
      ok: true,
      message:
        '0 deployment entries: 2 same, 0 different, 0 missing from site/, 1 kept in vercel/, 0 listed only, ' +
        '0 name conflicts; 0 site files not in the deployment',
    })
  })

  it.each([
    ['a different file', {}, { different: 1 }],
    ['a missing file', {}, { missing: 1 }],
    ['a name conflict', {}, { conflict: 1 }],
    ['a site file the deployment does not have', { notInDeployment: ['extra.html'] }, {}],
    ['an upload that Vercel built', { build: { framework: 'x', buildCommand: null, outputDirectory: null } }, {}],
  ])('fails for %s', (_label, overrides, summary) => {
    expect(verdict(report(overrides, summary)).ok).toBe(false)
  })

  it('passes a Git deployment, which it cannot compare, and says so', () => {
    const result = verdict(report({ fileTree: false, deployment: { ...report().deployment, source: 'git' } }))
    expect(result.ok).toBe(true)
    expect(result.message).toMatch(/^git deployment: the API has no file tree/)
  })
})

describe('describeError', () => {
  it('shows only the code of a file system error, whose message names the file', () => {
    let error: unknown
    try {
      readFileSync(path.join(tmpdir(), 'vercel-test-missing', 'site', 'private-page-name.html'))
    } catch (err) {
      error = err
    }
    expect(describeError(error)).toBe('file system error (ENOENT)')
    expect(describeError(error)).not.toContain('private-page-name')
  })

  it('keeps the message of any other error', () => {
    expect(describeError(new Error('Vercel API alias: HTTP 404'))).toBe('Vercel API alias: HTTP 404')
    expect(describeError(Object.assign(new Error('bad answer'), { code: 'ERR_X' }))).toBe('bad answer')
    expect(describeError('plain text')).toBe('plain text')
  })
})
