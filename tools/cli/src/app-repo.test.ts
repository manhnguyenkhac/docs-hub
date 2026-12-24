import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeHub, TEST_TOKEN } from './test/fake-hub.ts'

// The two workflows that publish the build of an app repository (T6.5): the rules that keep the hub token away from the
// code of the app, and their scripts run as GitHub runs them, against the fake hub. There is no YAML parser among the
// packages of this repo, so the files are read as text; their layout is ours.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const withoutComments = (text: string) => text.replace(/^ *#.*\n/gm, '').replace(/ +#.*$/gm, '')
const read = (file: string) => withoutComments(readFileSync(path.join(ROOT, file), 'utf8'))
const REUSABLE = read('.github/workflows/publish-app.yml')
const TEMPLATE = read('tools/cli/app-repo/publish-page.yml')
const FILES = [
  ['the reusable workflow', REUSABLE],
  ['the template of an app repo', TEMPLATE],
] as const

const count = (text: string, part: string | RegExp) => text.split(part).length - 1
/** The lines below `key:` that are indented deeper than it. */
function block(text: string, key: string): string {
  return new RegExp(`^( *)${key}:.*\n((?:\\1 .*\n|\\s*\n)*)`, 'm').exec(text)?.[2] ?? ''
}
const steps = (job: string) =>
  block(job, 'steps')
    .split(/^ {6}- /m)
    .slice(1)
const PUBLISH_STEPS = steps(block(REUSABLE, 'publish'))
/** The commands of a step, without the indentation of the file. */
const script = (step = '') => block(step, 'run').replace(/^ {10}/gm, '')

describe.each(FILES)('%s', (_name, workflow) => {
  it('pins every action to a commit', () => {
    const actions = [...workflow.matchAll(/uses: *(actions\/.*)/g)].map(([, action]) => action?.trim())
    expect(actions.length).toBeGreaterThan(0)
    for (const action of actions) expect(action).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/)
    expect(count(workflow, /uses:/)).toBe(actions.length + count(workflow, 'publish-app.yml@'))
  })

  it('may only read the repository, and leaves no credentials in a checkout', () => {
    expect(count(workflow, 'permissions:')).toBe(1)
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n\n/m)
    expect(count(workflow, 'persist-credentials: false')).toBe(count(workflow, 'actions/checkout@'))
  })

  it('puts no expression into a script', () => {
    const scripts = [...workflow.matchAll(/^( *)(?:- )?run: (.*\n(?:\1 {2}.*\n)*)/gm)].map(([, , text]) => text)
    expect(scripts).toHaveLength(count(workflow, / run: /))
    for (const text of scripts) expect(text).not.toContain('${{')
  })

  it('publishes one version at a time and never stops half-way', () => {
    expect(block(workflow, 'concurrency')).toMatch(/group: .+\n +cancel-in-progress: false\n/)
  })

  it('keeps dry runs out of the queue of the real ones: a waiting run is dropped for a newer one', () => {
    expect(block(workflow, 'concurrency')).toMatch(/group: .*\$\{\{ inputs\.dry-run && 'dry-run' \|\| '[a-z]+' \}\}/)
  })
})

describe('the reusable workflow', () => {
  it('runs only when a workflow calls it', () => {
    expect(block(REUSABLE, 'on').match(/^ {2}[a-z_]+(?=:)/gm)).toEqual(['  workflow_call'])
  })

  it('gives the token to the last step only, after everything is installed without scripts or a cache', () => {
    expect(count(REUSABLE, 'secrets.')).toBe(1)
    expect(PUBLISH_STEPS.at(-1)).toMatch(/^name: Publish\n.* DOCS_HUB_TOKEN: \$\{\{ secrets\.hub-token \}\}\n/s)
    expect(REUSABLE).toContain('npm ci --ignore-scripts --omit=dev --workspace @docs-hub/cli ')
    expect(REUSABLE).toContain('package-manager-cache: false')
    expect(REUSABLE).not.toMatch(/^ +cache:|actions\/cache/m)
  })

  it('publishes only when the step before it, which has no hub token, found no newer commit', () => {
    expect(PUBLISH_STEPS.at(-2)).toMatch(/id: newest\n/)
    expect(PUBLISH_STEPS.at(-2)).toMatch(/GH_TOKEN: \$\{\{ github\.token \}\}\n/)
    expect(PUBLISH_STEPS.at(-1)).toMatch(/^name: Publish\n +if: steps\.newest\.outputs\.newest == 'true'\n/)
  })

  it('fetches the build of this run into a folder of its own, before the commands of docs-hub', () => {
    const uses = PUBLISH_STEPS.map((step) => /uses: actions\/([a-z-]+)/.exec(step)?.[1]).filter(Boolean)
    expect(uses).toEqual(['download-artifact', 'checkout', 'setup-node'])
    const [, download = '', checkout = ''] = PUBLISH_STEPS
    expect(download).toMatch(/path: site\n/)
    expect(download).not.toMatch(/run-id|repository|github-token/)
    // The commit of this very file: the release that the caller names, never a branch.
    expect(checkout).toMatch(/ref: \$\{\{ job\.workflow_sha \}\}\n +path: hub\n/)
  })
})

describe('the template of an app repo', () => {
  it('starts for a push to the default branch or by hand', () => {
    expect(block(TEMPLATE, 'on').match(/^ {2}[a-z_]+(?=:)/gm)).toEqual(['  push', '  workflow_dispatch'])
    expect(block(TEMPLATE, 'push')).toBe('    branches: [main]\n')
  })

  it('hands the token to the publish job alone, which runs nothing itself', () => {
    expect(count(TEMPLATE, 'secrets')).toBe(2)
    expect(block(TEMPLATE, 'publish')).toMatch(/secrets:\n +hub-token: \$\{\{ secrets\.DOCS_HUB_TOKEN \}\}\n$/)
    expect(block(TEMPLATE, 'publish')).not.toMatch(/ (?:steps|run):/)
    expect(block(TEMPLATE, 'publish')).toMatch(/needs: build\n/)
  })

  it('calls docs-hub by commit, with the release as a comment', () => {
    const text = readFileSync(path.join(ROOT, 'tools/cli/app-repo/publish-page.yml'), 'utf8')
    expect(text).toMatch(
      /uses: OWNER\/docs-hub\/\.github\/workflows\/publish-app\.yml@[0-9a-f]{40} # cli-v\d+\.\d+\.\d+\n/,
    )
  })

  it('waits in another queue than the workflow it calls: the same one would never end', () => {
    expect(block(TEMPLATE, 'concurrency')).toContain('group: publish-page-')
    expect(block(REUSABLE, 'concurrency')).toContain('group: docs-hub-')
  })
})

/** Runs a script like GitHub does with `shell: bash`. */
function bash(commands: string, env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  const args = ['--noprofile', '--norc', '-eo', 'pipefail', '-c', commands]
  const child = spawn('bash', args, { cwd: ROOT, env: { ...process.env, ...env } })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
    })
  }
  return new Promise((resolve) => child.once('close', (code) => resolve({ code, output })))
}

// On Windows `bash` may be missing, or be the one of WSL, which sees neither this environment nor this Node.
const probe = spawnSync('bash', ['-c', 'printf %s "$PROBE"'], { env: { ...process.env, PROBE: 'ok' } })
const hasBash = process.env.CI !== undefined || probe.stdout?.toString() === 'ok'

describe.skipIf(!hasBash)('the scripts of the reusable workflow', () => {
  const RELEASE = 'octo/docs-hub/.github/workflows/publish-app.yml@'
  const run = { WORKFLOW_REF: `${RELEASE}refs/tags/cli-v1.0.0`, EVENT: 'push', REF: 'refs/heads/main' }
  const guard = (change: Partial<typeof run>) =>
    bash(script(PUBLISH_STEPS[0]), { ...run, DEFAULT_BRANCH: 'main', ...change })

  it.each([
    ['a push', {}],
    ['a run by hand', { EVENT: 'workflow_dispatch' }],
    ['a call by commit', { WORKFLOW_REF: `${RELEASE}${'a'.repeat(40)}` }],
  ])('let %s through', async (_case, change) => {
    expect(await guard(change)).toEqual({ code: 0, output: '' })
  })

  it.each([
    ['a call by branch', { WORKFLOW_REF: `${RELEASE}refs/heads/main` }, 'bản phát hành'],
    ['a branch named like a release', { WORKFLOW_REF: `${RELEASE}refs/heads/cli-v1.0.0` }, 'bản phát hành'],
    ['no release at all', { WORKFLOW_REF: '' }, 'bản phát hành'],
    ['another branch of the app', { REF: 'refs/heads/thu' }, 'nhánh mặc định'],
    ['a tag of the app', { REF: 'refs/tags/main' }, 'nhánh mặc định'],
    ['a pull request from a fork', { EVENT: 'pull_request_target' }, 'nhánh mặc định'],
    ['a run after another workflow', { EVENT: 'workflow_run' }, 'nhánh mặc định'],
  ])('stop %s', async (_case, change, message) => {
    const result = await guard(change)
    expect(result.code).toBe(1)
    expect(result.output).toContain(message)
  })

  describe('the look for a newer commit', () => {
    const SHA = '1a2b3c4d'.repeat(5)
    /** Runs the step against a GitHub that answers `status` and `tip`; also what it was asked and what the step says. */
    const look = async (tip: string, status = 200) => {
      const asked: unknown[] = []
      const github = createServer(({ url, headers: { accept, authorization } }, response) => {
        asked.push({ url, accept, authorization })
        response.writeHead(status).end(tip)
      })
      await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve))
      const dir = mkdtempSync(path.join(tmpdir(), 'docs-hub-tip-'))
      const outputs = path.join(dir, 'outputs')
      writeFileSync(outputs, '')
      try {
        const result = await bash(script(PUBLISH_STEPS.at(-2)), {
          GH_TOKEN: 'ma-cua-github',
          DEFAULT_BRANCH: 'main',
          GITHUB_API_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
          GITHUB_REPOSITORY: 'octo/dem-gio',
          GITHUB_SHA: SHA,
          GITHUB_OUTPUT: outputs.replaceAll('\\', '/'),
        })
        return { ...result, asked, outputs: readFileSync(outputs, 'utf8') }
      } finally {
        github.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }

    it('lets the newest commit through', async () => {
      expect(await look(SHA)).toEqual({
        code: 0,
        output: '',
        outputs: 'newest=true\n',
        asked: [
          {
            url: '/repos/octo/dem-gio/commits/heads/main',
            accept: 'application/vnd.github.sha',
            authorization: 'Bearer ma-cua-github',
          },
        ],
      })
    })

    it('publishes nothing for an older commit, and says how to publish the newest', async () => {
      const result = await look('b'.repeat(40))
      expect(result).toMatchObject({ code: 0, outputs: '' })
      expect(result.output).toMatch(/^::warning::Không đăng: nhánh main đã có commit mới hơn .+ hãy chạy tay /)
    })

    it('fails when GitHub does not say', async () => {
      const result = await look('Not Found', 404)
      expect(result.code).not.toBe(0)
      expect(result.outputs).toBe('')
    })
  })

  describe('the publish step', () => {
    let hub: FakeHub
    let dir: string
    beforeEach(async () => {
      hub = await new FakeHub().start()
      dir = mkdtempSync(path.join(tmpdir(), 'docs-hub-app-'))
      mkdirSync(path.join(dir, 'assets'))
      writeFileSync(path.join(dir, 'index.html'), '<script type="module" src="assets/main.js"></script>')
      writeFileSync(path.join(dir, 'assets/main.js'), 'document.title = "Đếm giờ"')
    })
    afterEach(async () => {
      await hub.stop()
      rmSync(dir, { recursive: true, force: true })
    })
    const publish = async (change: Record<string, string> = {}) => {
      const inputs = {
        SITE: dir,
        SLUG: 'dem-gio',
        APP_COMMIT: '1a2b3c4d'.repeat(5),
        DRY_RUN: 'false',
        ALLOW_SECRETS: 'false',
      }
      const result = await bash(script(PUBLISH_STEPS.at(-1)), { ...hub.env, ...inputs, ...change })
      expect(result.output).not.toContain(TEST_TOKEN)
      return result
    }

    it('tries first, then publishes, then has nothing left to do', async () => {
      hub.seed('dem-gio', { title: 'Đếm giờ', type: 'app', customer: 'Khách A' }, { 'index.html': 'bản cũ' })
      const tried = await publish({ DRY_RUN: 'true' })
      expect(tried).toMatchObject({ code: 0, output: expect.stringContaining('+ assets/main.js') })
      expect(tried.output).toContain('Chạy thử: chưa gửi gì lên hub.')
      expect(hub.writes).toEqual([])

      const published = await publish()
      expect(published).toMatchObject({ code: 0, output: expect.stringContaining('Đã ghi phiên bản') })
      expect(published.output).not.toContain('Khách A')
      expect(Object.keys(hub.content('dem-gio'))).toEqual(['assets/main.js', 'index.html'])
      expect(hub.pages.get('dem-gio')?.at(-1)).toMatchObject({
        source: 'app-build',
        message: 'Build từ commit 1a2b3c4',
        meta: { title: 'Đếm giờ', customer: 'Khách A' },
      })

      const again = await publish()
      expect(again).toMatchObject({ code: 0, output: expect.stringContaining('Không có gì thay đổi') })
      expect(hub.pages.get('dem-gio')).toHaveLength(2)
    })

    it('fails for a page that the hub does not have', async () => {
      const result = await publish()
      expect(result).toMatchObject({ code: 1, output: expect.stringContaining('Hub chưa có trang với slug này') })
    })

    it('stops at a key in the build, unless the caller allows it', async () => {
      hub.seed('dem-gio', {}, { 'index.html': 'bản cũ' })
      // Invented, in the shape of a web API key; built from parts for the sake of secret scanners.
      writeFileSync(path.join(dir, 'assets/main.js'), `AI${'za'}${'a1B2c'.repeat(7)}`)
      const stopped = await publish()
      expect(stopped).toMatchObject({ code: 1, output: expect.stringContaining('  - assets/main.js') })
      expect(hub.writes).toEqual([])
      expect((await publish({ ALLOW_SECRETS: 'true' })).code).toBe(0)
    })

    it('fails without a token, and says which one', async () => {
      const result = await publish({ DOCS_HUB_TOKEN: '' })
      expect(result).toMatchObject({ code: 2, output: expect.stringContaining('DOCS_HUB_TOKEN') })
    })

    it('takes an input as text, never as a command', async () => {
      const result = await publish({ SLUG: '$(touch chay-duoc)`touch chay-duoc`"; echo chay-duoc' })
      expect(result).toMatchObject({ code: 2, output: expect.stringContaining('Slug không hợp lệ') })
      expect(result.output).not.toContain('chay-duoc')
      expect(hub.requests).toEqual([])
    })
  })
})
