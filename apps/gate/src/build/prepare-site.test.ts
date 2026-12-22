import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SYNC_SCRIPT_TAG, syncScriptTag } from './html.ts'
import { PrepareSiteError, type PrepareSiteOptions, prepareSite } from './prepare-site.ts'

const COMMIT = '0123456789abcdef0123456789abcdef01234567'
const PAGE = '<!DOCTYPE html><html lang="vi"><head><title>Trang thử</title></head><body>Xin chào</body></html>'
const SYNC_JS = '/* sync.js giả lập */\n'

let root: string
let siteDir: string
let outDir: string
let syncScriptPath: string

async function writeTree(base: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(base, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

function options(overrides: Partial<PrepareSiteOptions> = {}): PrepareSiteOptions {
  return {
    siteDir,
    outDir,
    slug: 'trang-thu',
    commit: COMMIT,
    meta: { entry: 'index.html', spa: false, sync: false },
    ...overrides,
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort()
}

async function outExists(): Promise<boolean> {
  return readdir(outDir).then(
    () => true,
    () => false,
  )
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'prepare-site-'))
  siteDir = path.join(root, 'pages', 'trang-thu', 'site')
  outDir = path.join(root, 'out')
  syncScriptPath = path.join(root, 'sync.js')
  await mkdir(siteDir, { recursive: true })
  await writeFile(syncScriptPath, SYNC_JS)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('prepareSite', () => {
  it('copies site/ byte-for-byte and writes __hub/page.json', async () => {
    const binary = Uint8Array.from({ length: 256 }, (_, i) => i)
    await writeTree(siteDir, {
      'index.html': PAGE,
      'assets/logo.png': binary,
      'docs/sub/Ghi chú (1).txt': 'Nội dung',
      _headers: '/*\n  X-Test: 1\n',
    })
    const result = await prepareSite(options())
    expect(result).toEqual({ files: 4, htmlFiles: 1, injected: 0, notFound: 'created' })
    expect(await listFiles(outDir)).toEqual([
      '404.html',
      '__hub/page.json',
      '_headers',
      'assets/logo.png',
      'docs/sub/Ghi chú (1).txt',
      'index.html',
    ])
    expect(Buffer.compare(await readFile(path.join(outDir, 'assets/logo.png')), Buffer.from(binary))).toBe(0)
    expect(await readFile(path.join(outDir, 'index.html'), 'utf8')).toBe(PAGE)
    expect(await readFile(path.join(outDir, 'docs/sub/Ghi chú (1).txt'), 'utf8')).toBe('Nội dung')
    const pageInfo = await readFile(path.join(outDir, '__hub/page.json'), 'utf8')
    expect(JSON.parse(pageInfo)).toStrictEqual({ slug: 'trang-thu', commit: COMMIT })
  })

  it('injects the sync tag into every .html/.htm file and ships __hub/sync.js when sync is true', async () => {
    await writeTree(siteDir, { 'index.html': PAGE, 'docs/a.htm': PAGE, 'B.HTML': PAGE, 'data.json': '{"a":1}' })
    const result = await prepareSite(options({ meta: { entry: 'index.html', spa: false, sync: true }, syncScriptPath }))
    expect(result).toMatchObject({ files: 4, htmlFiles: 3, injected: 3 })
    for (const file of ['index.html', 'docs/a.htm', 'B.HTML']) {
      expect(await readFile(path.join(outDir, file), 'utf8')).toBe(PAGE.replace('<head>', `<head>${SYNC_SCRIPT_TAG}`))
    }
    expect(await readFile(path.join(outDir, 'data.json'), 'utf8')).toBe('{"a":1}')
    expect(await readFile(path.join(outDir, '__hub/sync.js'), 'utf8')).toBe(SYNC_JS)
  })

  it('writes the exclusions of the page onto every tag; without any the tag is the plain one', async () => {
    await writeTree(siteDir, { 'index.html': PAGE, 'docs/a.htm': PAGE })
    const meta = { entry: 'index.html', spa: false, sync: true }
    const syncExclude = { localStorage: ['nháp:*'], indexedDB: ['khoá & "mã"'] }
    const tag = syncScriptTag(syncExclude)
    expect(tag).not.toBe(SYNC_SCRIPT_TAG)
    await prepareSite(options({ meta: { ...meta, syncExclude }, syncScriptPath }))
    for (const file of ['index.html', 'docs/a.htm']) {
      expect(await readFile(path.join(outDir, file), 'utf8')).toBe(PAGE.replace('<head>', `<head>${tag}`))
    }

    for (const nothing of [{}, { localStorage: [], indexedDB: [] }]) {
      await rm(outDir, { recursive: true })
      await prepareSite(options({ meta: { ...meta, syncExclude: nothing }, syncScriptPath }))
      expect(await readFile(path.join(outDir, 'index.html'), 'utf8')).toBe(
        PAGE.replace('<head>', '<head><script src="/__hub/sync.js"></script>'),
      )
    }
  })

  it('does not touch HTML or ship sync.js when sync is false, even if a script or exclusions are given', async () => {
    await writeTree(siteDir, { 'index.html': PAGE })
    const meta = { entry: 'index.html', spa: false, sync: false, syncExclude: { localStorage: ['pin'] } }
    const result = await prepareSite(options({ meta, syncScriptPath }))
    expect(result.injected).toBe(0)
    expect(await readFile(path.join(outDir, 'index.html'), 'utf8')).toBe(PAGE)
    expect(await listFiles(outDir)).toEqual(['404.html', '__hub/page.json', 'index.html'])
  })

  it('creates a Vietnamese 404.html linking to the entry when spa is false', async () => {
    await writeTree(siteDir, { 'index.html': PAGE })
    await prepareSite(options({ meta: { entry: 'index.html', spa: false, sync: true }, syncScriptPath }))
    const page = await readFile(path.join(outDir, '404.html'), 'utf8')
    expect(page).toContain('<html lang="vi">')
    expect(page).toContain('Không tìm thấy trang')
    expect(page).toContain('<a href="/">Về trang đầu</a>')
    expect(page).not.toContain(SYNC_SCRIPT_TAG)

    await rm(outDir, { recursive: true })
    await writeTree(siteDir, { 'docs/start & end.html': PAGE })
    await prepareSite(options({ meta: { entry: 'docs/start & end.html', spa: false, sync: false } }))
    expect(await readFile(path.join(outDir, '404.html'), 'utf8')).toContain('href="/docs/start%20&amp;%20end.html"')
  })

  it("keeps the site's own 404.html", async () => {
    const own = '<!DOCTYPE html><title>404 riêng</title>'
    await writeTree(siteDir, { 'index.html': PAGE, '404.html': own })
    const result = await prepareSite(options())
    expect(result.notFound).toBe('kept')
    expect(await readFile(path.join(outDir, '404.html'), 'utf8')).toBe(own)
  })

  it('creates no 404.html when spa is true', async () => {
    await writeTree(siteDir, { 'index.html': PAGE })
    const result = await prepareSite(options({ meta: { entry: 'index.html', spa: true, sync: false } }))
    expect(result.notFound).toBe('spa')
    expect(await listFiles(outDir)).toEqual(['__hub/page.json', 'index.html'])
  })

  it('rejects spa: true with a root 404.html or an entry other than index.html', async () => {
    await writeTree(siteDir, { 'index.html': PAGE, 'app.html': PAGE, '404.html': PAGE })
    await expect(prepareSite(options({ meta: { entry: 'index.html', spa: true, sync: false } }))).rejects.toThrow(
      /404\.html/,
    )
    await rm(path.join(siteDir, '404.html'))
    await expect(prepareSite(options({ meta: { entry: 'app.html', spa: true, sync: false } }))).rejects.toThrow(
      /index\.html/,
    )
    expect(await outExists()).toBe(false)
  })

  it('rejects a missing entry file, comparing case exactly', async () => {
    await writeTree(siteDir, { 'Index.html': PAGE })
    await expect(prepareSite(options())).rejects.toThrow(PrepareSiteError)
    expect(await outExists()).toBe(false)
  })

  it.each([
    ['__hub/ folder', { '__hub/page.json': '{}' }],
    ['__HUB file', { __HUB: 'x' }],
    ['_worker.js file', { '_worker.js': 'export default {}' }],
    ['_Worker.js/ folder', { '_Worker.js/index.js': 'export default {}' }],
    ['_routes.json', { '_routes.json': '{"version":1,"include":[],"exclude":["/*"]}' }],
    ['_redirects', { _redirects: '/__hub/page.json /x.json 200' }],
    ['functions/ folder', { 'functions/a.js': 'x' }],
  ])('rejects reserved %s at the root of site/ and writes nothing', async (_case, files) => {
    await writeTree(siteDir, { 'index.html': PAGE, ...files })
    await expect(prepareSite(options())).rejects.toThrow(/ở gốc/)
    expect(await outExists()).toBe(false)
  })

  it('allows _headers and nested __hub or functions folders', async () => {
    await writeTree(siteDir, { 'index.html': PAGE, _headers: '', 'docs/__hub/a.txt': 'a', 'docs/functions/b.js': 'b' })
    await expect(prepareSite(options())).resolves.toMatchObject({ files: 4 })
  })

  it('rejects symbolic links', async () => {
    const outside = path.join(root, 'outside')
    await writeTree(outside, { 'secret.txt': 'bí mật' })
    await writeTree(siteDir, { 'index.html': PAGE })
    // A junction works on Windows without admin rights and is a plain directory link elsewhere.
    await symlink(outside, path.join(siteDir, 'linked'), 'junction')
    await expect(prepareSite(options())).rejects.toThrow(/symlink.*linked/)
    expect(await outExists()).toBe(false)
  })

  it('requires a sync script when sync is true', async () => {
    await writeTree(siteDir, { 'index.html': PAGE })
    const meta = { entry: 'index.html', spa: false, sync: true }
    await expect(prepareSite(options({ meta }))).rejects.toThrow(/--sync-script/)
    await expect(prepareSite(options({ meta, syncScriptPath: path.join(root, 'missing.js') }))).rejects.toThrow(
      /--sync-script/,
    )
    await expect(prepareSite(options({ meta, syncScriptPath: root }))).rejects.toThrow(/--sync-script/)
    expect(await outExists()).toBe(false)
  })

  it('refuses sync: true when site/ has an Angular service worker manifest', async () => {
    await writeTree(siteDir, { 'index.html': PAGE, 'ngsw.json': '{}' })
    const meta = { entry: 'index.html', spa: false, sync: true }
    await expect(prepareSite(options({ meta, syncScriptPath }))).rejects.toThrow(/ngsw\.json/)
    expect(await outExists()).toBe(false)
    await expect(prepareSite(options())).resolves.toMatchObject({ injected: 0 })
  })

  it.each(['Main', 'main', 'a_b', '', 'hub'])('rejects the invalid slug %j', async (slug) => {
    await writeTree(siteDir, { 'index.html': PAGE })
    await expect(prepareSite(options({ slug }))).rejects.toThrow(/Slug/)
  })

  it.each(['abc', COMMIT.toUpperCase(), `${COMMIT}0`])('rejects the invalid commit %j', async (commit) => {
    await writeTree(siteDir, { 'index.html': PAGE })
    await expect(prepareSite(options({ commit }))).rejects.toThrow(/Commit/)
  })

  it('refuses a non-empty out folder and overlapping folders', async () => {
    await writeTree(siteDir, { 'index.html': PAGE })
    await writeTree(outDir, { 'old.txt': 'cũ' })
    await expect(prepareSite(options())).rejects.toThrow(/trống/)
    await expect(prepareSite(options({ outDir: siteDir }))).rejects.toThrow(PrepareSiteError)
    await expect(prepareSite(options({ outDir: path.join(siteDir, 'out') }))).rejects.toThrow(PrepareSiteError)
    await expect(prepareSite(options({ outDir: path.dirname(siteDir) }))).rejects.toThrow(PrepareSiteError)
    // A child named "..out" is still inside site/.
    await expect(prepareSite(options({ outDir: path.join(siteDir, '..out') }))).rejects.toThrow(/trùng/)
    expect(await readdir(siteDir)).toEqual(['index.html'])

    await rm(outDir, { recursive: true })
    await mkdir(outDir)
    await expect(prepareSite(options())).resolves.toMatchObject({ files: 1 })
  })

  it('rejects a UTF-16 HTML file when sync is true, naming the file', async () => {
    await writeTree(siteDir, { 'index.html': PAGE, 'docs/utf16.html': Buffer.from(PAGE, 'utf16le') })
    const meta = { entry: 'index.html', spa: false, sync: true }
    await expect(prepareSite(options({ meta, syncScriptPath }))).rejects.toThrow(/docs\/utf16\.html/)
    expect(await outExists()).toBe(false)
  })

  it('does not count an HTML file that already has the sync tag as injected', async () => {
    const tagged = PAGE.replace('<head>', `<head>${SYNC_SCRIPT_TAG}`)
    await writeTree(siteDir, { 'index.html': tagged, 'b.html': PAGE })
    const meta = { entry: 'index.html', spa: false, sync: true }
    await expect(prepareSite(options({ meta, syncScriptPath }))).resolves.toMatchObject({ htmlFiles: 2, injected: 1 })
    expect(await readFile(path.join(outDir, 'index.html'), 'utf8')).toBe(tagged)
  })

  it.each([
    ['.env', { '.env': 'TOKEN=x' }],
    ['nested .env.local', { 'docs/.env.local': 'TOKEN=x' }],
    ['.npmrc', { 'assets/.npmrc': '//registry/:_authToken=x' }],
    ['id_rsa', { 'keys/id_rsa': 'x' }],
  ])('rejects the secret file %s and writes nothing', async (_case, files) => {
    await writeTree(siteDir, { 'index.html': PAGE, ...files })
    await expect(prepareSite(options())).rejects.toThrow(/bí mật/)
    expect(await outExists()).toBe(false)
  })

  // Windows cannot create these names; the Linux CI runner can, as can Git trees made through the API.
  it.skipIf(process.platform === 'win32').each([
    ['a backslash', '__hub\\page.json'],
    ['a control character', 'a\nb.html'],
    ['a trailing dot', 'docs.'],
  ])('rejects a name with %s and writes nothing', async (_case, name) => {
    await writeTree(siteDir, { 'index.html': PAGE, [name]: 'x' })
    await expect(prepareSite(options())).rejects.toThrow(/Tên không hợp lệ/)
    expect(await outExists()).toBe(false)
  })

  it('copies and injects a large HTML file end to end', async () => {
    const head = Buffer.from('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><pre>')
    const large = Buffer.concat([head, Buffer.alloc(12 * 1024 * 1024, 'x'), Buffer.from('</pre></body></html>')])
    await writeTree(siteDir, { 'index.html': large })
    await prepareSite(options({ meta: { entry: 'index.html', spa: false, sync: true }, syncScriptPath }))
    const output = await readFile(path.join(outDir, 'index.html'))
    const at = head.indexOf('<head>') + '<head>'.length
    expect(output.length).toBe(large.length + SYNC_SCRIPT_TAG.length)
    expect(output.subarray(at, at + SYNC_SCRIPT_TAG.length).toString()).toBe(SYNC_SCRIPT_TAG)
    expect(Buffer.compare(output.subarray(at + SYNC_SCRIPT_TAG.length), large.subarray(at))).toBe(0)
  })
})
