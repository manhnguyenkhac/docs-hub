import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from './io.ts'
import { ACCOUNT, APP_ID, type FakeApiState, HUB, OWNER, PROJECT } from './test/fake-apis.ts'
import { Harness } from './test/harness.ts'

// Everything except `secrets` and `rotate`, which have their own file.

let setup: Harness
const state = () => setup.apis.state

beforeEach(async () => {
  setup = await new Harness().start()
})
afterEach(async () => {
  setup.expectNoLeak()
  await setup.stop()
})

describe('app-url', () => {
  it('fills in the registration page with what the hub needs', async () => {
    const { code, output } = await setup.run(['app-url', '--hub', `${HUB}/`])
    expect(code).toBe(0)
    const url = new URL(output.trim())
    expect(url.origin + url.pathname).toBe('https://github.com/settings/apps/new')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      name: 'docs-hub-bot',
      url: HUB,
      public: 'false',
      webhook_active: 'true',
      webhook_url: `${HUB}/api/github/webhook`,
      contents: 'write',
      metadata: 'read',
      actions: 'read',
    })
    expect(url.searchParams.getAll('events[]')).toEqual(['push'])
    expect(url.searchParams.getAll('callback_urls[]')).toEqual([
      `${HUB}/api/auth/callback/github`,
      'http://localhost:5173/api/auth/callback/github',
    ])
  })

  it.each(['http://docs-hub.acct-test.workers.dev', `${HUB}/login`, 'docs-hub', 'http://localhost:5173'])(
    'refuses %s as the address of the hub',
    async (hub) => {
      expect((await setup.run(['app-url', '--hub', hub])).code).toBe(2)
    },
  )
})

describe('check', () => {
  it('passes with the key file as GitHub gives it, and changes nothing', async () => {
    const { code, output } = await setup.run(['check', ...setup.appOptions()], ['y'])
    expect(output).toContain('GitHub App đã sẵn sàng')
    expect(output).not.toMatch(/\[LỖI\]|\[XEM LẠI\]/)
    expect(output).toContain(`Đọc được HEAD của nhánh main ở ${OWNER}/docs-hub-content: ccccccc`)
    expect(code).toBe(0)
    // Creating an installation token is the only request that is not a read.
    const writes = setup.apis.requests.filter((request) => !request.startsWith('GET '))
    expect(writes).toEqual(['POST /github/app/installations/777/access_tokens'])
    expect(setup.wrangler.calls).toEqual([])
  })

  const CONTENT = `${OWNER}/docs-hub-content`
  const BACKUP = `${OWNER}/docs-hub-backup`
  const failures: [string, (s: FakeApiState) => void, string][] = [
    ['a missing permission', (s) => delete s.app.permissions.actions, 'thiếu quyền actions: read'],
    ['a weaker permission', (s) => Object.assign(s.app.permissions, { contents: 'read' }), 'thiếu quyền contents'],
    ['no push event', (s) => s.app.events.splice(0), 'chưa đăng ký sự kiện Push'],
    ['an App anybody can install', (s) => Object.assign(s, { publicStatus: 200 }), 'Tài khoản bất kỳ cài được App'],
    ['an App of an organization', (s) => Object.assign(s.app.owner, { type: 'Organization' }), 'thuộc một tổ chức'],
    ['another webhook address', (s) => Object.assign(s, { hook: { url: 'https://example.com' } }), 'Webhook của App'],
    ['a webhook without TLS checks', (s) => Object.assign(s.hook ?? {}, { insecure_ssl: '1' }), 'SSL verification'],
    ['no webhook', (s) => Object.assign(s, { hook: null }), 'Webhook của App phải bật'],
    ['no content repo', (s) => delete s.repos[CONTENT], 'chưa được cài vào repo nội dung'],
    ['no backup repo', (s) => delete s.repos[BACKUP], 'chưa được cài vào repo sao lưu'],
    ['a public backup repo', (s) => Object.assign(s.repos[BACKUP] ?? {}, { private: false }), 'đang CÔNG KHAI'],
    ['a suspended installation', (s) => Object.assign(s.installation, { suspended_at: '2026-01-01' }), 'tạm dừng'],
    ['permissions not accepted yet', (s) => Object.assign(s.installation, { permissions: {} }), 'chưa nhận quyền mới'],
  ]
  it.each(failures)('reports %s', async (_, change, message) => {
    change(state())
    const { code, output } = await setup.run(['check', ...setup.appOptions()], ['y'])
    expect(output).toMatch(new RegExp(`\\[LỖI\\].*${message}`))
    expect(code).toBe(1)
  })

  it('points out more access than needed without refusing it', async () => {
    Object.assign(state().app.permissions, { issues: 'write', actions: 'write' })
    state().installation.repository_selection = 'all'
    const { code, output } = await setup.run(['check', ...setup.appOptions()], ['y'])
    expect(output).toContain('[XEM LẠI] App có quyền thừa, nên bỏ: actions: write, issues: write.')
    expect(output).toContain('[XEM LẠI] App đang được cài vào MỌI repo')
    expect(code).toBe(0)
  })

  it.each(['Docs-Hub-Content', 'docs-hub-content.git'])(
    'refuses the content repo as the backup repo (%s)',
    async (name) => {
      const same = ['--backup-repo', `${OWNER}/${name}`]
      const { code, output } = await setup.run(['check', ...setup.appOptions(), ...same], ['y'])
      expect(output).toContain('Repo sao lưu phải khác repo nội dung')
      expect(code).toBe(1)
    },
  )

  it('says what to look at when GitHub refuses the key', async () => {
    const options = ['--hub', HUB, '--app-id', '999', '--key', setup.keyFile]
    const { code, output } = await setup.run(['check', ...options], ['y'])
    expect(output).toContain('GitHub không nhận khoá này cho App ID này')
    expect(code).toBe(1)
  })

  it('asks before the first request', async () => {
    for (const answers of [['n'], [''], []]) {
      const { code, output } = await setup.run(['check', ...setup.appOptions()], answers)
      expect(output).toContain('Đã dừng')
      expect(code).toBe(1)
    }
    expect(setup.apis.requests).toEqual([])
  })

  it('refuses a key file inside the public repo, a missing one and one that is no key', async () => {
    const check = (key: string) => setup.run(['check', '--hub', HUB, '--app-id', APP_ID, '--key', key])
    expect((await check(path.join(REPO_ROOT, 'app.pem'))).output).toContain('repo công khai')
    expect((await check(path.join(setup.dir, 'none.pem'))).output).toContain('Không đọc được file khoá')
    writeFileSync(setup.keyFile, 'something private')
    const { code, output } = await check(setup.keyFile)
    expect(output).toContain('không phải khoá riêng')
    expect(output).not.toContain('something private')
    expect(code).toBe(2)
  })
})

describe('pages-fail-closed', () => {
  const ARGV = ['pages-fail-closed', '--account', ACCOUNT, '--pages', PROJECT]
  const project = (production: object, preview: object, production_branch = 'main') => ({
    production_branch,
    deployment_configs: { production, preview },
  })
  const CLOSED = { fail_open: false }

  it('passes only when both environments fail closed', async () => {
    const { code, output } = await setup.run(ARGV, [setup.apis.cloudflareToken, 'y'], { env: {} })
    expect(output).toContain('[ĐẠT] production: Fail closed')
    expect(output).toContain('[ĐẠT] preview: Fail closed')
    expect(code).toBe(0)
  })

  it.each([
    ['preview is open', project(CLOSED, { fail_open: true }), '[LỖI] preview: Fail open'],
    ['production is open', project({ fail_open: true }, CLOSED), '[LỖI] production: Fail open'],
    ['Cloudflare does not say', project(CLOSED, {}), '[LỖI] preview: Fail open'],
    ['production is another branch', project(CLOSED, CLOSED, 'master'), '[LỖI] Nhánh production không phải main'],
  ])('reports it when %s', async (_, answer, message) => {
    state().pagesProject = answer
    const { code, output } = await setup.run(ARGV, ['y'])
    expect(output).toContain(message)
    expect(code).toBe(1)
  })

  it('reports a refused token and a missing project', async () => {
    const refused = await setup.run(ARGV, ['not-the-token', 'y'], { env: {} })
    expect(refused.output).toContain('Cloudflare không nhận token này (403)')
    state().pagesStatus = 404
    const missing = await setup.run(ARGV, ['y'])
    expect(missing.output).toContain(`Không có Pages project "${PROJECT}"`)
    expect([refused.code, missing.code]).toEqual([1, 1])
  })
})

describe('the command line', () => {
  it('refuses secrets typed as options, and does not repeat what was typed', async () => {
    const typed = 'abcdef0123456789'
    for (const options of [[`--client-secret=${typed}`], ['--password-pepper', typed]]) {
      const { code, output } = await setup.run(['secrets', ...setup.appOptions(), ...options])
      expect(code).toBe(2)
      expect(output).toContain('Secret không nhận trên dòng lệnh')
      expect(output).not.toContain(typed)
    }
    const { code, output } = await setup.run(['check', ...setup.appOptions(), typed])
    expect(code).toBe(2)
    expect(output).not.toContain(typed)
  })

  it('does not repeat a key typed where the path of its file belongs', async () => {
    // The first is refused already by the option parser, which does not take a value that starts with "-".
    const pasted = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestonly'
    const unquoted = 'MIIEpAIBAAKCAQEAtestonly\nMORE'
    expect((await setup.run(['check', '--hub', HUB, '--app-id', '1', '--key', unquoted])).output).toContain(
      'không phải nội dung khoá',
    )
    for (const key of [pasted, unquoted]) {
      const { code, output } = await setup.run(['check', '--hub', HUB, '--app-id', '1', '--key', key])
      expect(code).toBe(2)
      expect(output).not.toContain('MIIEpAIBAAKCAQEAtestonly')
    }
  })

  it('names the missing options and unknown commands', async () => {
    const missing = await setup.run(['secrets', '--hub', HUB])
    expect(missing.output).toContain('Thiếu --app-id, --key, --pages')
    const unknown = await setup.run(['deploy'])
    expect(unknown.output).toContain('Không có lệnh này')
    expect([missing.code, unknown.code]).toEqual([2, 2])
  })
})
