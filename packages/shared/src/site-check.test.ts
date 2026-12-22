import { describe, expect, it } from 'vitest'
import {
  checkSiteFiles,
  PUBLISH_MAX_FILES,
  SITE_MAX_FILE_BYTES,
  SYNC_TAG_BYTES,
  siteProblemMessage,
} from './site-check.ts'

const META = { entry: 'index.html', spa: false, sync: false }
const files = (...paths: string[]) => paths.map((path) => ({ path, size: 10 }))
const codes = (list: { path: string; size: number }[], meta = META) => checkSiteFiles(list, meta).map((p) => p.code)

describe('checkSiteFiles', () => {
  it('accepts a normal page', () => {
    expect(
      codes(files('index.html', 'css/site.css', '_headers', 'ảnh/sơ đồ.png', 'docs/functions/a.js', '.gitignore')),
    ).toEqual([])
  })

  it.each([
    ['__hub/page.json', 'reserved_name'],
    ['_WORKER.js', 'reserved_name'],
    ['functions/api.js', 'reserved_name'],
    ['a/.env.local', 'secret_file'],
    ['.env/readme.txt', 'secret_file'],
    ['../index.html', 'unsafe_path'],
    ['/index.css', 'unsafe_path'],
    ['a//b.css', 'unsafe_path'],
    ['a\\b.css', 'unsafe_path'],
    ['a /b.css', 'unsafe_path'],
    ['du-an/.Git/config', 'unsafe_path'],
    ['a'.repeat(501), 'unsafe_path'],
  ])('refuses %s', (path, code) => {
    expect(checkSiteFiles(files('index.html', path), META)).toEqual([{ code, path }])
  })

  it('refuses a path used twice, or as both a file and a folder', () => {
    expect(codes(files('index.html', 'a', 'a'))).toEqual(['duplicate_path'])
    expect(checkSiteFiles(files('index.html', 'a/b/c.css', 'a/b'), META)).toEqual([
      { code: 'duplicate_path', path: 'a/b' },
    ])
  })

  it('needs the entry file in the right letter case', () => {
    expect(codes(files('Index.html'))).toEqual(['entry_missing'])
    expect(codes([])).toEqual(['no_files'])
  })

  it('applies the single-page app and sync rules', () => {
    expect(codes(files('app.html', '404.html'), { entry: 'app.html', spa: true, sync: false })).toEqual([
      'spa_entry',
      'spa_not_found_page',
    ])
    expect(codes(files('index.html', 'ngsw.json'), { ...META, sync: true })).toEqual(['sync_service_worker'])
  })

  it('limits the size and number of files', () => {
    const html = [{ path: 'index.html', size: SITE_MAX_FILE_BYTES }]
    expect(codes(html)).toEqual([])
    expect(codes(html, { ...META, sync: true })).toEqual(['file_too_large'])
    // The list of syncExclude makes the script tag longer.
    const nearly = [{ path: 'index.html', size: SITE_MAX_FILE_BYTES - SYNC_TAG_BYTES }]
    const syncExclude = { localStorage: ['pin'] }
    expect(checkSiteFiles(nearly, { ...META, sync: true })).toEqual([])
    expect(checkSiteFiles(nearly, { ...META, sync: true, syncExclude })).toMatchObject([{ code: 'file_too_large' }])
    expect(checkSiteFiles(nearly, { ...META, syncExclude })).toEqual([])
    expect(codes(files(...Array.from({ length: PUBLISH_MAX_FILES + 1 }, (_, i) => `${i}.html`)))).toEqual([
      'too_many_files',
    ])
  })

  it('explains every problem in Vietnamese', () => {
    const problems = checkSiteFiles(files('__hub/a', '.env', 'a//b'), { entry: 'x.html', spa: true, sync: false })
    for (const problem of problems) expect(siteProblemMessage(problem)).toMatch(/[ạảãáàăâđêôơưếệộờợủứữ]/i)
  })
})
