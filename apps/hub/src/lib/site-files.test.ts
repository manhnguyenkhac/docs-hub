import { describe, expect, it } from 'vitest'
import {
  cleanSiteFiles,
  entryOptions,
  fileRows,
  fitEntry,
  formatBytes,
  removedPaths,
  serviceWorkerIn,
  suggestEntry,
  withoutFile,
} from './site-files'

const files = (...paths: string[]) => paths.map((path) => ({ path }))
const paths = (list: { path: string }[]) => list.map((file) => file.path)

describe('cleanSiteFiles', () => {
  it('strips one folder shared by every file, and only one', () => {
    expect(paths(cleanSiteFiles(files('dist/index.html', 'dist/assets/app.js')).files)).toEqual([
      'index.html',
      'assets/app.js',
    ])
    expect(paths(cleanSiteFiles(files('a/b/index.html', 'a/b/app.js')).files)).toEqual(['b/index.html', 'b/app.js'])
  })

  it('keeps folders when a file sits next to them or the names only start alike', () => {
    expect(paths(cleanSiteFiles(files('index.html', 'assets/app.js')).files)).toEqual(['index.html', 'assets/app.js'])
    expect(paths(cleanSiteFiles(files('app/index.html', 'app2/x.js')).files)).toEqual(['app/index.html', 'app2/x.js'])
  })

  it('skips leftovers of the system in any letter case and reports them', () => {
    const result = cleanSiteFiles(
      files(
        'site/index.html',
        'site/.DS_Store',
        '__MACOSX/site/._index.html',
        'site/img/THUMBS.DB',
        'site/.git/config',
      ),
    )
    expect(paths(result.files)).toEqual(['index.html'])
    expect(result.skipped).toEqual([
      'site/.DS_Store',
      '__MACOSX/site/._index.html',
      'site/img/THUMBS.DB',
      'site/.git/config',
    ])
  })

  it('keeps every other file, secrets included, for the checks to refuse', () => {
    expect(paths(cleanSiteFiles(files('x/index.html', 'x/.env', 'x/functions/a.js')).files)).toEqual([
      'index.html',
      '.env',
      'functions/a.js',
    ])
  })

  it('writes Windows separators, "./" and split accents in one way', () => {
    expect(
      paths(cleanSiteFiles(files('.\\trang\\a.html', './index.html', 'ca\u0300i.html'.normalize('NFD'))).files),
    ).toEqual(['trang/a.html', 'index.html', 'c\u00e0i.html'])
  })

  it('does not turn a path outside the site into one inside it', () => {
    expect(paths(cleanSiteFiles(files('../index.html')).files)).toEqual(['../index.html'])
    expect(paths(cleanSiteFiles(files('/index.html', '/a.js')).files)).toEqual(['/index.html', '/a.js'])
  })

  it('keeps the other fields of a file', () => {
    expect(cleanSiteFiles([{ path: 'a/b.js', size: 3 }]).files).toEqual([{ path: 'b.js', size: 3 }])
  })
})

describe('suggestEntry', () => {
  it('prefers index.html at the root, then the only HTML file', () => {
    expect(suggestEntry(['a.html', 'index.html'])).toBe('index.html')
    expect(suggestEntry(['a.html', 'Index.htm'])).toBe('Index.htm')
    expect(suggestEntry(['style.css', 'bao-cao.html', '404.html'])).toBe('bao-cao.html')
    expect(suggestEntry(['docs/trang.html', 'app.js'])).toBe('docs/trang.html')
  })

  it('leaves the choice to the owner when it is not clear', () => {
    expect(suggestEntry(['a.html', 'b.html'])).toBeNull()
    expect(suggestEntry(['a.css'])).toBeNull()
    // page.json does not accept this name.
    expect(suggestEntry(['a#1.html'])).toBeNull()
    expect(entryOptions(['a#1.html', 'b.html', 'c.css'])).toEqual(['b.html'])
  })
})

describe('fitEntry', () => {
  it('names a lone HTML file after the entry', () => {
    expect(fitEntry(files('Báo cáo (2).html'), 'index.html')).toEqual({
      files: files('index.html'),
      entry: 'index.html',
      change: { kind: 'renamed', from: 'Báo cáo (2).html', to: 'index.html' },
    })
    expect(fitEntry(files('moi.html'), 'bao-cao.html').files).toEqual(files('bao-cao.html'))
  })

  it('follows the only HTML file of a set instead of renaming it', () => {
    expect(fitEntry(files('bao-cao.html', 'app.js'), 'index.html')).toEqual({
      files: files('bao-cao.html', 'app.js'),
      entry: 'bao-cao.html',
      change: { kind: 'entry', from: 'index.html', to: 'bao-cao.html' },
    })
  })

  it('renames the only HTML file of a set when asked to', () => {
    expect(fitEntry(files('bao-cao.html', 'app.js'), 'index.html', true)).toEqual({
      files: files('index.html', 'app.js'),
      entry: 'index.html',
      change: { kind: 'renamed', from: 'bao-cao.html', to: 'index.html' },
    })
    expect(fitEntry(files('a.html', 'b.html'), 'index.html', true).change).toBeNull()
  })

  it('changes nothing when the entry exists or cannot be guessed', () => {
    expect(fitEntry(files('index.html', 'a.html'), 'index.html').change).toBeNull()
    expect(fitEntry(files('a.html', 'b.html'), 'index.html')).toMatchObject({ entry: 'index.html', change: null })
    expect(fitEntry(files('anh.png'), 'index.html')).toMatchObject({ files: files('anh.png'), change: null })
    expect(fitEntry([], 'index.html').change).toBeNull()
  })
})

it('knows a service worker by the usual names', () => {
  for (const path of ['sw.js', 'app/sw.min.js', 'service-worker.js', 'serviceWorker.mjs', 'firebase-messaging-sw.js']) {
    expect(serviceWorkerIn(['index.html', path]), path).toBe(path)
  }
  expect(serviceWorkerIn(['index.html', 'swiper.js', 'answer.js', 'sw.html', 'sw/app.js'])).toBeUndefined()
})

it('lists the files a new version drops', () => {
  expect(removedPaths(files('index.html', 'cu.png'), files('index.html', 'moi.png'))).toEqual(['cu.png'])
})

it('leaves out one file by its place, also when two have the same path', () => {
  const twice = [
    { path: 'a.html', n: 1 },
    { path: 'a.html', n: 2 },
  ]
  expect(withoutFile(twice, 0)).toEqual([{ path: 'a.html', n: 2 }])
  expect(withoutFile(files('a.html'), 0)).toBeNull()
})

it('lists the files that stop the page first', () => {
  const problems = [{ path: '_headers' }, { path: '_worker.js' }, { path: 'index2.html' }, {}]
  const rows = fileRows(files('index.html', '_headers', 'a.js', '_worker.js'), problems)
  expect(rows.map(({ file, index, rejected }) => [file.path, index, rejected])).toEqual([
    ['_headers', 1, true],
    ['_worker.js', 3, true],
    ['index.html', 0, false],
    ['a.js', 2, false],
  ])
})

it('formats sizes the Vietnamese way', () => {
  expect([0, 1023, 1536, 1024 * 1024 * 2.25].map(formatBytes)).toEqual(['0 B', '1023 B', '1,5 KB', '2,3 MB'])
})
