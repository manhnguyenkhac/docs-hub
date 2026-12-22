import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseAuthEnv } from '../../../apps/hub/worker/auth/config.ts'
import { parseContentRepoEnv } from '../../../apps/hub/worker/catalog/content-repo.ts'
import { createAppJwt, importAppPrivateKey } from '../../../apps/hub/worker/github/app-jwt.ts'
import { parseGitHubAppEnv } from '../../../apps/hub/worker/github/index.ts'
import { parseWebhookSecret } from '../../../apps/hub/worker/github/webhook.ts'
import { parseGateEnv } from '../../../apps/hub/worker/lib/gate-env.ts'
import { REPO_ROOT } from './io.ts'
import { ACCOUNT, APP_ID, CLIENT_ID, HUB, OWNER, PROJECT } from './test/fake-apis.ts'
import type { WranglerState } from './test/fake-wrangler.ts'
import { Harness } from './test/harness.ts'

let setup: Harness
const github = () => setup.apis.state
const worker = () => setup.wrangler.worker

beforeEach(async () => {
  setup = await new Harness().start()
})
afterEach(async () => {
  // Whatever a test did, no secret was shown or passed as an argument (process.test.ts adds wrangler's environment).
  setup.expectNoLeak()
  await setup.stop()
})

const PRODUCTION = `Pages project ${PROJECT}, môi trường production`
const PREVIEW = `Pages project ${PROJECT}, môi trường preview`
const APP = 'GitHub App (webhook secret)'
const WORKER = 'Worker docs-hub'
/** Where rotate writes names that go to the Pages project. */
const PAGES = ['--pages', PROJECT, '--account', ACCOUNT]
const STOPPED_AT_WORKER = /ĐÃ đặt xong:\n.*production.*preview.*LỖI, coi như CHƯA đặt:\n {2}Worker docs-hub/s

/** Every random secret in every place that has it. */
function generated() {
  const pick = (values: Record<string, string> | null, names: string[]) => names.map((name) => values?.[name])
  const gate = ['COOKIE_SECRET', 'GRANT_SECRET', 'PASSWORD_PEPPER']
  return [
    pick(worker(), ['GRANT_SECRET', 'PASSWORD_PEPPER', 'BETTER_AUTH_SECRET', 'GITHUB_WEBHOOK_SECRET']),
    pick(setup.pages.production, gate),
    pick(setup.pages.preview, gate),
    github().hook?.secret,
  ]
}

/** The places agree with each other, and the real hub and the real gate accept what they got. */
async function expectCompleteSetup(): Promise<void> {
  const hubEnv = worker() ?? {}
  const { production, preview } = setup.pages
  expect(parseAuthEnv(hubEnv)).toMatchObject({ baseURL: HUB, githubClientId: CLIENT_ID, ownerGitHubId: '4242' })
  expect(parseGitHubAppEnv(hubEnv)).toMatchObject({ appId: APP_ID, installationId: '777' })
  expect(parseContentRepoEnv(hubEnv)).toEqual({ owner: OWNER, name: 'docs-hub-content' })
  // Loaded by URL, like the gate below: this code is typed against the Worker types, which this program does not have.
  const { parseBackupRepoEnv } = await import(/* @vite-ignore */ `${REPO_ROOT}/apps/hub/worker/backup/backup-repo.ts`)
  expect(parseBackupRepoEnv(hubEnv)).toEqual({ owner: OWNER, name: 'docs-hub-backup' })
  // The Worker's own importer takes the converted key.
  await createAppJwt(APP_ID, await importAppPrivateKey(hubEnv.GITHUB_APP_PRIVATE_KEY ?? ''), Date.now())
  expect(parseWebhookSecret(hubEnv)).toBe(github().hook?.secret)
  expect(github().hook).toMatchObject({ url: `${HUB}/api/github/webhook`, insecure_ssl: '0' })

  const { readConfig } = await import(/* @vite-ignore */ `${REPO_ROOT}/apps/gate/src/server/config.ts`)
  const hub = parseGateEnv(hubEnv)
  for (const environment of [production, preview]) {
    expect(readConfig(environment)).toEqual({
      grantSecret: hub.grantSecret,
      pepper: hub.passwordPepper,
      cookieSecret: production.COOKIE_SECRET,
      hubOrigin: HUB,
    })
  }
  const random = [hub.grantSecret, hub.passwordPepper, hubEnv.BETTER_AUTH_SECRET, hubEnv.GITHUB_WEBHOOK_SECRET]
  expect(new Set([...random, production.COOKIE_SECRET]).size).toBe(5)
  expect(hubEnv).not.toHaveProperty('COOKIE_SECRET')
}

describe('secrets', () => {
  it('sets up everything on a new account, for both Pages environments', async () => {
    const { code, output } = await setup.runSecrets()
    expect(output).toContain('Đọc lại thấy đủ tên ở cả ba nơi')
    expect(output).toMatch(/\nXong\. /)
    expect(code).toBe(0)
    await expectCompleteSetup()
  })

  it('covers exactly the settings the hub documents', async () => {
    await setup.runSecrets()
    const example = readFileSync(path.join(REPO_ROOT, 'apps/hub/.dev.vars.example'), 'utf8')
    const documented = [...example.matchAll(/^([A-Z_]+)=/gm)].map((match) => match[1])
    expect(new Set(Object.keys(worker() ?? {}))).toEqual(new Set(documented))
  })

  it('takes the address of the pages from Cloudflare, which adds a suffix to a name that is taken', async () => {
    const domains = `docs.example.com, ${PROJECT}-4xy.pages.dev`
    Object.assign(setup.wrangler.projects[PROJECT] ?? {}, { domains })
    const { output } = await setup.runSecrets()
    expect(worker()?.PAGES_HOST).toBe(`${PROJECT}-4xy.pages.dev`)
    expect(output).toContain(`https://<slug>.${PROJECT}-4xy.pages.dev`)
  })

  it('keeps the random secrets on a second run, and the client secret when nothing is pasted', async () => {
    await setup.runSecrets()
    const before = generated()
    const { code, output } = await setup.runSecrets(['y', '', 'y'])
    expect(code).toBe(0)
    expect(generated()).toEqual(before)
    expect(output).toContain('Giữ nguyên PASSWORD_PEPPER')
    expect(output).toContain('Giữ client secret đang có.')
    expect(output).not.toContain('Tạo mới')
    expect(worker()?.GITHUB_APP_CLIENT_SECRET).toBe(github().clientSecret)
    expect(setup.apis.requests.filter((request) => request.startsWith('PATCH'))).toHaveLength(1)
  })

  it.each([
    ['a no to the first question', ['n']],
    ['a no to the last question', ['y', 'CLIENT', 'n']],
    ['an input that ended', ['y', 'CLIENT']],
  ])('sets nothing after %s', async (_, answers) => {
    const { code } = await setup.runSecrets(answers.map((a) => (a === 'CLIENT' ? github().clientSecret : a)))
    expect(code).toBe(1)
    expect(worker()).toBeNull()
    expect(setup.pages).toMatchObject({ production: {}, preview: {} })
    expect(setup.wrangler.calls.filter((call) => call.stdin !== '')).toEqual([])
    expect(github().hook).not.toHaveProperty('secret')
  })

  it('shows names and places with --dry-run and contacts nobody', async () => {
    const { code, output } = await setup.run(['secrets', ...setup.appOptions(), '--pages', PROJECT, '--dry-run'])
    expect(code).toBe(0)
    for (const place of [PRODUCTION, PREVIEW, APP, WORKER]) expect(output).toContain(`  ${place}:`)
    for (const name of [
      'PASSWORD_PEPPER',
      'COOKIE_SECRET',
      'HUB_URL',
      'GITHUB_APP_PRIVATE_KEY',
      'GITHUB_BACKUP_REPO',
    ]) {
      expect(output).toContain(name)
    }
    expect(setup.apis.requests).toEqual([])
    expect(setup.wrangler.calls).toEqual([])
  })

  it('does not ask Cloudflare anything when the App is not ready', async () => {
    github().app.events = []
    const { code, output } = await setup.runSecrets()
    expect(output).toContain('Chưa đặt gì')
    expect(code).toBe(1)
    expect(setup.wrangler.calls).toEqual([])
  })

  const unreadable: [string, (state: WranglerState) => void, string][] = [
    ['wrangler is not signed in', (s) => Object.assign(s, { loggedOut: true }), 'npx wrangler login'],
    ['wrangler answers something unknown', (s) => Object.assign(s, { oddOutput: true }), 'Không đọc được kết quả'],
    ['the project does not exist', (s) => Object.assign(s, { projects: {} }), 'Không thấy Pages project'],
  ]
  it.each(unreadable)('sends nothing when %s', async (_, change, message) => {
    change(setup.wrangler)
    const { code, output } = await setup.runSecrets()
    expect(output).toContain(message)
    expect(code).toBe(1)
    expect(setup.wrangler.calls.filter((call) => call.stdin !== '')).toEqual([])
  })

  it('refuses a client secret GitHub does not accept, and an empty one', async () => {
    const wrong = await setup.runSecrets(['y', 'f'.repeat(40), 'y'])
    expect(wrong.output).toContain('GitHub từ chối client secret này')
    const empty = await setup.runSecrets(['y', '', 'y'])
    expect(empty.output).toContain('Thiếu client secret')
    expect([wrong.code, empty.code]).toEqual([1, 2])
    expect(worker()).toBeNull()
  })

  const failWrangler = (failing?: string) => () => Object.assign(setup.wrangler, { failing })
  const failHook = (hookPatchStatus: number) => () => Object.assign(github(), { hookPatchStatus })
  it.each([
    { failed: PRODUCTION, breakIt: failWrangler('pages secret bulk production'), done: [] },
    { failed: PREVIEW, breakIt: failWrangler('pages secret bulk preview'), done: [PRODUCTION] },
    { failed: APP, breakIt: failHook(500), done: [PRODUCTION, PREVIEW] },
    { failed: WORKER, breakIt: failWrangler('secret bulk'), done: [PRODUCTION, PREVIEW, APP] },
  ])('says what was set when "$failed" fails, and a second run completes it', async ({ failed, breakIt, done }) => {
    breakIt()
    const { code, output } = await setup.runSecrets()
    expect(code).toBe(1)
    const places = [PRODUCTION, PREVIEW, APP, WORKER]
    /** The places listed under one title of the report. */
    const under = (title: string) => {
      const [, rest = ''] = output.split(`\n${title}\n`)
      const block = rest.split(/\n(?! )/)[0]
      return places.filter((place) => block?.includes(`  ${place}:`))
    }
    expect(under('ĐÃ đặt xong:')).toEqual(done)
    expect(under('LỖI, coi như CHƯA đặt:')).toEqual([failed])
    expect(under('CHƯA đụng tới:')).toEqual(places.slice(places.indexOf(failed) + 1))
    expect(output).toContain('chạy lại đúng lệnh này')
    expect(Object.keys(setup.pages.production).length > 0).toBe(done.includes(PRODUCTION))
    expect(Object.keys(setup.pages.preview).length > 0).toBe(done.includes(PREVIEW))
    expect(worker()).toBeNull()

    failWrangler()()
    failHook(200)()
    const again = await setup.runSecrets()
    expect(again.code).toBe(0)
    if (done.includes(PRODUCTION)) expect(again.output).toContain('Tạo mới GRANT_SECRET, GHI ĐÈ bản đang có')
    await expectCompleteSetup()
  })

  it.each(['pages secret bulk production', 'pages secret bulk preview', 'secret bulk'])(
    'is completed by a second run when "%s" wrote its values but reported a failure',
    async (failing) => {
      Object.assign(setup.wrangler, { failing, failure: 'written' })
      expect((await setup.runSecrets()).code).toBe(1)
      failWrangler()()
      expect((await setup.runSecrets()).code).toBe(0)
      await expectCompleteSetup()
    },
  )

  it('says what was set also when wrangler cannot be started any more', async () => {
    Object.assign(setup.wrangler, { failing: 'secret bulk', failure: 'crash' })
    const { code, output } = await setup.runSecrets()
    expect(code).toBe(1)
    expect(output).toContain('Không chạy được wrangler.')
    expect(output).toMatch(STOPPED_AT_WORKER)
  })

  it('reads Fail closed back after writing, since that writes the same settings of the project', async () => {
    const { code, output } = await setup.runSecrets()
    expect(code).toBe(0)
    expect(output).toMatch(
      /Đọc lại Fail closed[^\n]*\n {2}\[ĐẠT\] production: Fail closed\n {2}\[ĐẠT\] preview: Fail closed/,
    )

    github().pagesProject = { production_branch: 'main', deployment_configs: { production: {}, preview: {} } }
    const reopened = await setup.runSecrets(['y', '', 'y'])
    expect(reopened.code).toBe(1)
    expect(reopened.output).toContain('[LỖI] preview: Fail open')
    expect(reopened.output).toContain('Các giá trị đã ghi xong')
    expect(reopened.output).not.toMatch(/\nXong\./)
  })

  it('says it could not check the client secret when GitHub answers neither yes nor no', async () => {
    for (const status of [403, 429, 503]) {
      github().clientSecretStatus = status
      const { output } = await setup.runSecrets()
      expect(output).toContain(`[XEM LẠI] Chưa kiểm được client secret (GitHub trả ${status})`)
      expect(output).not.toContain('[ĐẠT] GitHub nhận client secret')
    }
  })

  it('asks for the Cloudflare token without showing it when it is not in the environment', async () => {
    const token = setup.apis.cloudflareToken
    const { code } = await setup.run(
      ['secrets', ...setup.appOptions(), ...PAGES],
      [token, 'y', github().clientSecret, 'y'],
      { env: {} },
    )
    expect(code).toBe(0)
  })

  it('takes no answer from a pipe, and changes nothing then', async () => {
    const piped = { isTerminal: false }
    const secrets = await setup.run(['secrets', ...setup.appOptions(), ...PAGES], ['y', 'x', 'y'], piped)
    const rotate = await setup.run(['rotate', 'BETTER_AUTH_SECRET'], ['y'], piped)
    for (const { code, output } of [secrets, rotate]) {
      expect(code).toBe(2)
      expect(output).toContain('chỉ chạy khi bạn tự trả lời trong terminal')
    }
    expect(setup.apis.requests).toEqual([])
    expect(setup.wrangler.calls).toEqual([])
  })

  it('never replaces by itself a secret that is in use', async () => {
    await setup.runSecrets()
    delete setup.pages.preview.PASSWORD_PEPPER
    const before = generated()
    const { code, output } = await setup.runSecrets()
    expect(code).toBe(1)
    expect(generated()).toEqual(before)
    expect(output).toContain(`PASSWORD_PEPPER đang được dùng nhưng thiếu ở: ${PREVIEW}`)
    expect(output).toContain('MỌI mật khẩu trang đã đặt đều hỏng')

    const command = /npm run setup -- (rotate .*)/.exec(output)?.[1]?.split(' ') ?? []
    expect((await setup.run(command, ['y'])).code).toBe(0)
    expect((await setup.runSecrets()).code).toBe(0)
    await expectCompleteSetup()
  })
})

describe('rotate', () => {
  const rotateWebhook = () => ['rotate', 'GITHUB_WEBHOOK_SECRET', '--app-id', APP_ID, '--key', setup.keyFile]

  beforeEach(async () => {
    await setup.runSecrets()
  })

  it('replaces only the named secrets, everywhere they are used', async () => {
    const before = structuredClone({ worker: worker(), ...setup.pages })
    const { code, output } = await setup.run(['rotate', 'GRANT_SECRET', 'COOKIE_SECRET', ...PAGES], ['y'])
    expect(code).toBe(0)
    expect(output).toContain('deploy lại MỌI trang')
    const { production } = setup.pages
    expect(worker()?.GRANT_SECRET).not.toBe(before.worker?.GRANT_SECRET)
    expect(production.COOKIE_SECRET).not.toBe(before.production.COOKIE_SECRET)
    expect({ ...worker(), GRANT_SECRET: '' }).toEqual({ ...before.worker, GRANT_SECRET: '' })
    expect(production.PASSWORD_PEPPER).toBe(before.production.PASSWORD_PEPPER)
    await expectCompleteSetup()
  })

  it('changes the webhook secret in the App and the hub together', async () => {
    const before = github().hook
    expect((await setup.run(rotateWebhook(), ['y'])).code).toBe(0)
    expect(github().hook).toEqual({ ...before, secret: expect.any(String) })
    expect(github().hook?.secret).not.toBe(before?.secret)
    await expectCompleteSetup()
  })

  it('does not call it done when the webhook of the App points elsewhere', async () => {
    Object.assign(github().hook ?? {}, { url: 'https://example.com/other' })
    const { code, output } = await setup.run(rotateWebhook(), ['y'])
    expect(code).toBe(1)
    expect(output).toContain('Webhook của App không trỏ tới hub')
  })

  it('says to run it again when it stops half-way, which makes the places equal again', async () => {
    const names = ['GRANT_SECRET', 'PASSWORD_PEPPER']
    Object.assign(setup.wrangler, { failing: 'secret bulk' })
    const { code, output } = await setup.run(['rotate', ...names, ...PAGES], ['y'])
    expect(code).toBe(1)
    expect(output).toMatch(STOPPED_AT_WORKER)
    expect(output).toContain('chạy lại đúng lệnh này ngay')
    expect(setup.pages.preview.GRANT_SECRET).not.toBe(worker()?.GRANT_SECRET)

    // `secrets` sees names only, so it must not pass for the cure.
    setup.wrangler.failing = undefined
    expect((await setup.runSecrets()).output).toContain('chỉ so được tên')
    expect((await setup.run(['rotate', ...names, ...PAGES], ['y'])).code).toBe(0)
    await expectCompleteSetup()
  })

  it('refuses to rotate a secret that is not in use where it is read, writing nothing', async () => {
    // Another account signed in to wrangler: there is no Worker docs-hub there.
    const before = structuredClone(setup.wrangler)
    setup.wrangler.worker = null
    const other = await setup.run(['rotate', 'GRANT_SECRET', 'COOKIE_SECRET', ...PAGES], ['y'])
    expect(other.code).toBe(1)
    expect(other.output).toContain('Chưa thấy secret đang dùng:\n  GRANT_SECRET: Worker docs-hub')
    expect(other.output).toContain('npx wrangler whoami')

    setup.wrangler.worker = before.worker
    delete setup.pages.preview.COOKIE_SECRET
    const missing = await setup.run(['rotate', 'COOKIE_SECRET', ...PAGES], ['y'])
    expect(missing.code).toBe(1)
    expect(missing.output).toContain(`COOKIE_SECRET: ${PREVIEW}`)
    expect(setup.wrangler.calls.filter((call) => call.stdin !== '')).toEqual(
      before.calls.filter((call) => call.stdin !== ''),
    )
  })

  it('reads Fail closed back after writing to the Pages project', async () => {
    const { output } = await setup.run(['rotate', 'COOKIE_SECRET', ...PAGES], ['y'])
    expect(output).toContain('[ĐẠT] preview: Fail closed')
    const hubOnly = await setup.run(['rotate', 'BETTER_AUTH_SECRET'], ['y'])
    expect(hubOnly.output).not.toContain('Fail closed')
  })

  it('asks for the cookie secret too when the grant secret leaked', async () => {
    const rotate = async (...names: string[]) => (await setup.run(['rotate', ...names, ...PAGES], ['n'])).output
    expect(await rotate('GRANT_SECRET')).toContain('thay cùng lúc cả COOKIE_SECRET')
    expect(await rotate('GRANT_SECRET', 'COOKIE_SECRET')).not.toContain('cùng lúc')
  })

  it('names the consequence and changes nothing after a no', async () => {
    const before = structuredClone(setup.wrangler)
    const { code, output } = await setup.run(['rotate', 'PASSWORD_PEPPER', ...PAGES], ['n'])
    expect(output).toContain('MỌI mật khẩu trang đã đặt đều hỏng')
    expect(code).toBe(1)
    expect(setup.wrangler).toEqual(before)
  })

  it.each([
    ['rotate'],
    ['rotate GITHUB_APP_PRIVATE_KEY --pages pages-test'],
    ['rotate GRANT_SECRET'],
    ['rotate GRANT_SECRET --pages pages-test'],
    ['rotate GITHUB_WEBHOOK_SECRET'],
  ])('refuses "%s"', async (line) => {
    const before = structuredClone(setup.wrangler)
    expect((await setup.run(line.split(' '), ['y'])).code).toBe(2)
    expect(setup.wrangler).toEqual(before)
  })
})
