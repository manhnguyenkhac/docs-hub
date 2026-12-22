import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FakeHub, TEST_TOKEN } from './test/fake-hub.ts'

// The installed command as a process of its own: launcher, exit codes and streams.

const BIN = fileURLToPath(new URL('../bin/docs-hub.js', import.meta.url))

let hub: FakeHub
let dir: string

beforeEach(async () => {
  hub = await new FakeHub().start()
  dir = mkdtempSync(path.join(tmpdir(), 'docs-hub-bin-'))
  writeFileSync(path.join(dir, 'index.html'), 'mới')
})
afterEach(async () => {
  await hub.stop()
  rmSync(dir, { recursive: true, force: true })
})

function docsHub(...args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  // Not spawnSync: the fake hub answers from this process.
  const child = spawn(process.execPath, [BIN, ...args], { cwd: dir, env: { ...process.env, ...hub.env } })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  return new Promise((resolve) => child.once('close', (code) => resolve({ code, stdout, stderr })))
}

it('publishes a new version from a shell and prints only its result on stdout', { timeout: 30_000 }, async () => {
  hub.seed('demo', { title: 'Trang thử' }, { 'index.html': 'cũ' })
  const result = await docsHub('push', '.', '--slug', 'demo', '--json')
  expect(result.code).toBe(0)
  // No experimental warning of Node either.
  expect(result.stderr).not.toContain('Warning')
  expect(JSON.parse(result.stdout).commit).toBe(hub.pages.get('demo')?.at(-1)?.commit)
  expect(hub.content('demo')).toEqual({ 'index.html': 'mới' })
  expect(new Set(hub.requests.map((request) => request.authorization))).toEqual(new Set([`Bearer ${TEST_TOKEN}`]))
})

it('exits with 1 when the hub refuses and 2 for a wrong command', { timeout: 30_000 }, async () => {
  hub.revoked = true
  const refused = await docsHub('push', '.', '--slug', 'demo')
  expect(refused).toMatchObject({ code: 1, stdout: '' })
  expect(refused.stderr).toContain('đã bị thu hồi')
  expect((await docsHub('push')).code).toBe(2)
})

it('never tells the user to run npx in a way that can download a package of the same name', async () => {
  const readme = (tool: string) => readFileSync(new URL(`../../${tool}/README.md`, import.meta.url), 'utf8')
  const help = (await docsHub('--help')).stdout
  for (const text of [help, readme('cli'), readme('mcp')]) {
    expect(text).not.toMatch(/npx (?:--no )?docs-hub/)
    expect(text).toContain('npx --no -- docs-hub')
  }
})
