import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HubClient, hubConfigFrom } from '@docs-hub/cli'
import { FakeHub } from '@docs-hub/cli/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTools } from './tools.ts'

// Paths that only Windows has. Everything else about the tools is tested through the real server.

let hub: FakeHub
let dir: string

beforeEach(async () => {
  hub = await new FakeHub().start()
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'docs-hub-tools-')))
  writeFileSync(path.join(dir, 'index.html'), 'a')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await hub.stop()
  rmSync(dir, { recursive: true, force: true })
})

function check(directory: string) {
  const tool = createTools((signal) => new HubClient(hubConfigFrom(hub.env), signal)).find(
    ({ name }) => name === 'check_publish',
  )
  const args = { slug: 'moi', mode: 'create', directory, title: 'Mới', type: 'note', project: 'Dự án A' }
  return tool?.call(args, { signal: new AbortController().signal, progress: () => {} })
}

describe.runIf(process.platform === 'win32')('a folder on Windows', () => {
  it('may be given in another letter case', async () => {
    expect((await check(dir.toUpperCase()))?.structured).toMatchObject({ directory: dir })
  })

  it('is refused on a mapped drive, which can stand for any folder', async () => {
    // What Windows answers for a drive made with `subst`.
    vi.spyOn(realpathSync, 'native').mockReturnValue('Q:\\trang')
    await expect(check(dir)).rejects.toThrow('Thư mục thật là "Q:\\trang"')
    expect(hub.requests).toEqual([])
  })
})
