import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ACCOUNT, HUB, PROJECT } from './test/fake-apis.ts'
import { Harness } from './test/harness.ts'

// The command as a process of its own, as `npm run setup` starts it: real streams, exit codes and environment.

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url))
const FAKE_WRANGLER = fileURLToPath(new URL('./test/fake-wrangler.ts', import.meta.url))
const WITH_FAKES = fileURLToPath(new URL('./test/setup-process.ts', import.meta.url))
// A busy machine needs seconds for each of the dozen processes.
const TIMEOUT = { timeout: 120_000 }

let setup: Harness

beforeEach(async () => {
  setup = await new Harness().start()
})
afterEach(() => setup.stop())

async function start(script: string, argv: string[], stdin = '', env: Record<string, string> = {}) {
  const stateFile = path.join(setup.dir, 'wrangler.json')
  writeFileSync(stateFile, JSON.stringify(setup.wrangler))
  const fakes = { FAKE_APIS_ORIGIN: setup.apis.origin, FAKE_WRANGLER, FAKE_WRANGLER_STATE: stateFile }
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...argv], {
    env: { ...process.env, ...fakes, ...env },
  })
  const streams = { stdout: '', stderr: '' }
  for (const name of ['stdout', 'stderr'] as const) {
    child[name].setEncoding('utf8').on('data', (chunk: string) => {
      streams[name] += chunk
    })
  }
  child.stdin.on('error', () => {})
  child.stdin.end(stdin)
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
  setup.wrangler = JSON.parse(readFileSync(stateFile, 'utf8'))
  return { code, ...streams }
}

it('shows no secret, even when wrangler quotes them all in an error', TIMEOUT, async () => {
  // On a pipe nothing can be hidden, so the client secret comes from the environment.
  const env = {
    GITHUB_APP_CLIENT_SECRET: setup.apis.state.clientSecret,
    CLOUDFLARE_API_TOKEN: setup.apis.cloudflareToken,
  }
  setup.wrangler.failing = 'secret bulk'
  const argv = ['secrets', ...setup.appOptions(), '--pages', PROJECT, '--account', ACCOUNT]
  const { code, stdout, stderr } = await start(WITH_FAKES, argv, 'y\ny\n', env)
  expect({ code, stderr }).toEqual({ code: 1, stderr: '' })
  // Everything before the Worker went through, and the Worker was sent all its settings on stdin.
  expect(setup.pages.preview).toHaveProperty('COOKIE_SECRET')
  const sent = JSON.parse(setup.wrangler.calls.at(-1)?.stdin ?? '{}')
  expect(sent).toMatchObject({ GITHUB_APP_CLIENT_SECRET: env.GITHUB_APP_CLIENT_SECRET })
  expect(stdout).toContain('API failed: ')
  expect(stdout).toContain('[đã ẩn]')
  expect(setup.secretValues()).toContain(sent.GRANT_SECRET)
  setup.expectNoLeak(stdout + stderr)
  // Without it wrangler's debug log on disk would hold the request bodies.
  for (const call of setup.wrangler.calls) expect(call.env).toContain('WRANGLER_LOG_SANITIZE=true')
})

it('starts from the entry point npm uses, and ends by itself', TIMEOUT, async () => {
  const url = await start(MAIN, ['app-url', '--hub', HUB])
  expect(url).toMatchObject({ code: 0, stderr: '' })
  expect(url.stdout).toMatch(/^https:\/\/github\.com\/settings\/apps\/new\?\S+\n$/)
  const stopped = await start(MAIN, ['check', ...setup.appOptions()], 'n\n')
  expect(stopped).toMatchObject({ code: 1, stderr: '' })
  // A pipe cannot answer for the commands that write.
  const piped = await start(MAIN, ['secrets', ...setup.appOptions(), '--pages', PROJECT, '--account', ACCOUNT], 'y\n')
  expect(piped).toMatchObject({ code: 2, stderr: '' })
  expect(piped.stdout).toContain('chỉ chạy khi bạn tự trả lời trong terminal')
})
