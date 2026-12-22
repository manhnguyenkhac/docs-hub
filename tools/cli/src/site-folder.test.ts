import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PUBLISH_MAX_FILES } from '@docs-hub/shared'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readSiteFolder } from './site-folder.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'docs-hub-site-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('does not follow a site/ that is a link', async () => {
  mkdirSync(path.join(dir, 'ngoai'))
  mkdirSync(path.join(dir, 'trang'))
  writeFileSync(path.join(dir, 'trang', 'page.json'), '{}')
  symlinkSync(path.join(dir, 'ngoai'), path.join(dir, 'trang', 'site'), 'junction')
  await expect(readSiteFolder(path.join(dir, 'trang'))).rejects.toMatchObject({
    code: 'not_regular_file',
    details: ['site'],
  })
})

it('stops when a file changes after it was checked', async () => {
  writeFileSync(path.join(dir, 'index.html'), 'a')
  const { files } = await readSiteFolder(dir)
  writeFileSync(path.join(dir, 'index.html'), 'dài hơn')
  await expect(files[0]?.read()).rejects.toMatchObject({ code: 'file_changed' })
})

// Creating and reading the files takes seconds while other test files run.
it('does not read a huge folder to the end', { timeout: 30_000 }, async () => {
  for (let index = 0; index < PUBLISH_MAX_FILES + 50; index++) writeFileSync(path.join(dir, `${index}.txt`), '')
  expect((await readSiteFolder(dir)).files).toHaveLength(PUBLISH_MAX_FILES + 1)
})
