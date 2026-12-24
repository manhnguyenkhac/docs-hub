import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MAX_SLUG_LENGTH, type PageMeta, PUBLISH_MAX_FILES } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { run } from './main.ts'
import { FakeHub, TEST_TOKEN } from './test/fake-hub.ts'

let hub: FakeHub
let dir: string

beforeEach(async () => {
  hub = await new FakeHub().start()
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'docs-hub-cli-')))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await hub.stop()
  rmSync(dir, { recursive: true, force: true })
})

/** Writes files into a folder below the temporary one and returns that folder. */
function write(folder: string, files: Record<string, string | Uint8Array>): string {
  const root = path.join(dir, folder)
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    writeFileSync(path.join(root, name), content)
  }
  return root
}

/** A `git push` to "demo" that lands after a restore read the newest version again, right before the restore. */
function pushedBeforeRestore(meta: { customer: string }): void {
  let reads = 0
  hub.meanwhile.set('GET /api/pages/demo/versions', () => {
    if (++reads === 2) hub.seed('demo', meta, { 'index.html': 'từ git' })
  })
}

async function cli(args: string[], options: { env?: Record<string, string>; tty?: boolean } = {}) {
  let stdout = ''
  let stderr = ''
  const code = await run(args, {
    env: options.env ?? hub.env,
    cwd: () => dir,
    stdout: {
      write(text) {
        stdout += text
      },
    },
    stderr: {
      write(text) {
        stderr += text
      },
      isTTY: options.tty === true,
    },
  })
  // Holds for every run of every test: the token never reaches the screen.
  expect(stdout + stderr).not.toContain(TEST_TOKEN)
  return { code, stdout, stderr, json: () => JSON.parse(stdout) }
}

// Invented text in the shape of a token and of a private key, for the content scan to catch. Built from parts, so that
// no secret scanner sees a real-looking value in this file.
const SCANNER_BAIT = `ghp${'_'}${'a1B2'.repeat(9)}`
const KEY_BAIT = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')
const PRIVATE_ADDRESS = [10, 0, 0, 5].join('.')

const NEW_PAGE = ['--title', 'Trang thử', '--type', 'note', '--project', 'Dự án A']

describe('docs-hub push', () => {
  it('publishes a folder as a new page', async () => {
    write('trang', { 'index.html': '<h1>Xin chào</h1>', 'anh/logo.svg': '<svg/>' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--tag', 'a', '--tag', 'b'])
    expect(result.code).toBe(0)
    const [version] = hub.pages.get('demo') ?? []
    expect(result.stdout).toContain(`Đã ghi phiên bản ${version?.commit}`)
    expect(result.stdout).toContain(`${hub.url}/pages/demo`)
    expect(version?.meta).toMatchObject({ title: 'Trang thử', status: 'active', tags: ['a', 'b'], entry: 'index.html' })
    expect(hub.content('demo')).toEqual({ 'index.html': '<h1>Xin chào</h1>', 'anh/logo.svg': '<svg/>' })
  })

  it('publishes a new version: keeps the metadata, sends only what changed, drops files that are gone', async () => {
    hub.seed('demo', { title: 'Tiêu đề cũ', customer: 'Khách A' }, { 'index.html': 'cũ', 'a.css': 'a{}', 'cu.js': '1' })
    write('trang', { 'index.html': 'mới', 'a.css': 'a{}' })
    const result = await cli(['push', 'trang', '--slug', 'demo', '--note', 'Sửa chữ', '--json'])
    expect(result.code).toBe(0)
    const versions = hub.pages.get('demo') ?? []
    expect(versions).toHaveLength(2)
    expect(versions[1]).toMatchObject({ message: 'Sửa chữ', meta: { title: 'Tiêu đề cũ', customer: 'Khách A' } })
    expect(hub.content('demo')).toEqual({ 'index.html': 'mới', 'a.css': 'a{}' })
    expect(hub.writes).toEqual(['POST /api/publish/blobs', 'POST /api/publish/commit'])
    expect(result.json()).toMatchObject({
      slug: 'demo',
      commit: versions[1]?.commit,
      created: false,
      metaChanges: [],
      files: { total: 2, added: [], changed: ['index.html'], removed: ['cu.js'], unchanged: 1 },
    })
  })

  it('changes only the metadata given as options; a blank one removes the field', async () => {
    hub.seed('demo', { title: 'Cũ', customer: 'Khách A', spa: true, tags: ['x'] }, { 'index.html': 'a' })
    write('trang', { 'index.html': 'a' })
    const args = ['push', 'trang', '--slug', 'demo', '--title', 'Mới', '--customer', '', '--tag', '', '--no-spa']
    const result = await cli([...args, '--customer-change', 'rename'])
    expect(result.stderr).toContain('Thông tin đổi: customer, spa, tags, title')
    const meta = hub.pages.get('demo')?.at(-1)?.meta
    expect(meta).toMatchObject({ title: 'Mới', type: 'note', spa: false, tags: [] })
    expect(meta).not.toHaveProperty('customer')
    expect(hub.writes).toEqual(['POST /api/publish/commit'])
  })

  it('reads a page folder of the content repo: page.json replaces the metadata, options win, only site/ is sent', async () => {
    hub.seed('demo', { title: 'Cũ', summary: 'Mô tả cũ' }, { 'index.html': 'a' })
    write('pages/demo', {
      'page.json': `﻿${JSON.stringify({ title: 'Từ file', type: 'guide', project: 'Dự án B', status: 'draft' })}`,
      'site/index.html': 'b',
      'snapshot.json': '{}',
    })
    expect((await cli(['push', 'pages/demo', '--slug', 'demo', '--project', 'Dự án C'])).code).toBe(0)
    const meta = hub.pages.get('demo')?.at(-1)?.meta
    expect(meta).toMatchObject({ title: 'Từ file', type: 'guide', project: 'Dự án C', status: 'draft' })
    expect(meta).not.toHaveProperty('summary')
    expect(hub.content('demo')).toEqual({ 'index.html': 'b' })
  })

  it('keeps the customer when page.json names none, until an option removes it', async () => {
    hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    const meta = { title: 'demo', type: 'note', project: 'Dự án A', status: 'active' }
    write('demo', { 'page.json': JSON.stringify(meta), 'site/index.html': 'b' })
    const kept = await cli(['push', 'demo', '--slug', 'demo', '--json'])
    expect(kept.stderr).toContain('page.json không ghi khách hàng nên giữ khách hàng hiện tại: Khách A')
    expect(kept.json()).toMatchObject({ customerKept: true, metaChanges: [] })
    expect(hub.pages.get('demo')?.at(-1)?.meta.customer).toBe('Khách A')
    const removed = await cli([
      'push',
      'demo',
      '--slug',
      'demo',
      '--customer',
      '',
      '--customer-change',
      'rename',
      '--json',
    ])
    expect(removed.json()).toMatchObject({
      customerKept: false,
      metaChanges: ['customer'],
      customerChange: { from: 'Khách A', to: null, as: 'rename' },
    })
    expect(hub.pages.get('demo')?.at(-1)?.meta).not.toHaveProperty('customer')
  })

  it('asks what another customer means before it sends anything, and names both answers', async () => {
    hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    hub.visibility.set('demo', 'link')
    write('trang', { 'index.html': 'b' })
    const args = ['push', 'trang', '--slug', 'demo', '--customer', 'Khách B']
    const refused = await cli(args)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(
      [
        'Khách hàng đổi từ "Khách A" thành "Khách B". Cần chọn một trong hai:',
        '  ? Chỉ sửa tên khách (rename): quyền xem, mật khẩu, link chia sẻ và dữ liệu ứng dụng đã lưu của trang giữ nguyên.',
        '  ? Giao cho khách khác (transfer): hub đưa trang về Riêng tư, xoá mật khẩu, thu hồi mọi link chia sẻ và xoá dữ liệu ứng dụng đã lưu của trang; không hoàn tác được.',
      ].join('\n'),
    )
    expect(refused.stderr).toMatch(
      /\nChưa ghi gì: khách hàng của trang đổi từ "Khách A" thành "Khách B", .+ Chạy lại với --customer-change rename hoặc --customer-change transfer\.\n$/,
    )
    expect((await cli([...args, '--json'])).json().error.code).toBe('customer_change_required')
    expect((await cli([...args, '--customer-change', 'maybe'])).code).toBe(2)
    const dry = await cli([...args, '--dry-run'])
    expect(dry).toMatchObject({ code: 0, stderr: '' })
    expect(dry.stdout).toContain('Cần chọn một trong hai:')
    expect(hub.writes).toEqual([])

    const renamed = await cli([...args, '--customer-change', 'rename', '--json'])
    expect(renamed.json()).toMatchObject({ customerChange: { from: 'Khách A', to: 'Khách B', as: 'rename' } })
    expect(hub.customerAnswers).toEqual(['rename'])
    expect(hub.visibility.get('demo')).toBe('link')
  })

  it('says what a transfer did, and sends no answer when the customer stays', async () => {
    hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    hub.visibility.set('demo', 'password')
    write('trang', { 'index.html': 'b' })
    const args = ['push', 'trang', '--slug', 'demo', '--customer-change', 'transfer']
    const result = await cli([...args, '--customer', 'Khách B'])
    expect(result.code).toBe(0)
    // Its readers lose access, so they do not see the new content.
    expect(result.stderr).toContain('Quyền xem: Mật khẩu\n')
    expect(result.stderr).toContain(
      'Khách hàng đổi từ "Khách A" thành "Khách B". Giao cho khách khác (transfer): hub đưa trang về Riêng tư,',
    )
    expect(result.stdout).toMatch(/\nGiao cho khách khác: hub đưa trang về Riêng tư, xoá mật khẩu, .+\n$/)
    expect(hub.visibility.get('demo')).toBeUndefined()

    write('trang', { 'index.html': 'c' })
    const same = await cli([...args, '--json'])
    expect(same.json()).toMatchObject({ customerChange: null })
    expect(same.stderr).not.toContain('Khách hàng đổi')
    expect(hub.customerAnswers).toEqual(['transfer', undefined])
    expect(hub.shownNames).toEqual([{ from: 'Khách A', to: 'Khách B' }, undefined])
  })

  it('stops with the names of the hub when the customer changed after the question', async () => {
    const old = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    hub.seed('demo', { customer: 'Khách B' }, { 'index.html': 'b' })
    pushedBeforeRestore({ customer: 'Khách C' })
    const result = await cli(['restore', 'demo', old, '--customer-change', 'transfer'])
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/\nChưa ghi gì: khách hàng của trang đổi từ "Khách C" thành "Khách A", /)
    expect(hub.pages.get('demo')).toHaveLength(3)
  })

  it('does not call a page reset when the hub found the customer of the older version already', async () => {
    const old = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    hub.seed('demo', { customer: 'Khách B' }, { 'index.html': 'b' })
    pushedBeforeRestore({ customer: 'Khách A' })
    const result = await cli(['restore', 'demo', old, '--customer-change', 'transfer'])
    expect(result.stdout).toMatch(
      /\nHub không thấy trang đổi khách nên không đặt lại: quyền xem, mật khẩu, .+ giữ nguyên\.\n$/,
    )
    expect(result.stdout).not.toContain('Riêng tư')
  })

  it('says plainly when the hub could not reset the access yet, and what to do', async () => {
    const old = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    hub.visibility.set('demo', 'link')
    hub.accessReset = 'pending'
    write('trang', { 'index.html': 'b' })
    const pushed = await cli([
      'push',
      'trang',
      '--slug',
      'demo',
      '--customer',
      'Khách B',
      '--customer-change',
      'transfer',
    ])
    expect(pushed.code).toBe(0)
    const pending =
      'Quyền xem của trang chưa được đặt lại: bản của khách mới đã được ghi nhưng khách cũ có thể vẫn mở được trang cho tới khi hub xử lý xong. Mở trang trên hub và đặt về Riêng tư ngay.'
    expect(pushed.stdout).toContain(`\n${pending}\n`)
    expect(pushed.stdout).not.toContain('hub đưa trang về Riêng tư')
    const restored = await cli(['restore', 'demo', old, '--customer-change', 'transfer', '--json'])
    expect(restored.json()).toMatchObject({ accessReset: 'pending' })
    hub.accessReset = 'done'
    write('trang', { 'index.html': 'c' })
    const done = await cli([
      'push',
      'trang',
      '--slug',
      'demo',
      '--customer',
      'Khách B',
      '--customer-change',
      'transfer',
      '--json',
    ])
    expect(done.json()).toMatchObject({ accessReset: 'done' })
    // A value this client does not know yet is no reason to doubt the version, but no reset that is done either.
    hub.accessReset = 'later' as never
    const later = await cli(['restore', 'demo', old, '--customer-change', 'transfer', '--json'])
    expect(later.json()).toMatchObject({ commit: expect.any(String), accessReset: 'pending' })
    // A new page on the slug of an old one that the catalog still has is reset as well.
    hub.accessReset = 'pending'
    const created = await cli(['push', 'trang', '--slug', 'moi', '--title', 'Mới', '--type', 'note', '--project', 'P'])
    expect(created.stdout).toContain(
      '\nQuyền xem của trang chưa được đặt lại: trang mới đã được ghi nhưng ai mở được trang cũ cùng tên có thể vẫn mở được trang cho tới khi hub xử lý xong. Mở trang trên hub và đặt về Riêng tư ngay.\n',
    )
    hub.accessReset = 'done'
    const again = await cli(['push', 'trang', '--slug', 'moi-2', '--title', 'Mới', '--type', 'note', '--project', 'P'])
    expect(again.stdout).toMatch(
      /\nTên trang từng thuộc một trang cũ nên hub đưa trang về Riêng tư, .+; không hoàn tác được\.\n$/,
    )
  })

  it('takes the customer from page.json as the hub does, not from a catalog that a git push left behind', async () => {
    hub.seed('demo', { customer: 'Khách B' }, { 'index.html': 'a' })
    hub.catalogCustomer.set('demo', 'Khách A')
    write('trang', { 'index.html': 'b' })
    const same = await cli(['push', 'trang', '--slug', 'demo', '--json'])
    expect(same.json()).toMatchObject({ commit: expect.any(String), customerChange: null })
    expect(same.stderr).not.toContain('Khách hàng đổi')
    write('khac', { 'index.html': 'c' })
    const other = await cli(['push', 'khac', '--slug', 'demo', '--customer', 'Khách C', '--json'])
    expect(other.json().error.message).toContain('đổi từ "Khách B" thành "Khách C"')
    expect(hub.customerAnswers).toEqual([undefined])
  })

  it('names both customers when the hub asks for an answer itself', async () => {
    const old = hub.seed('demo', {}, { 'index.html': 'a' })
    hub.seed('demo', {}, { 'index.html': 'b' })
    write('trang', { 'index.html': 'c' })
    const asked = (customer: object) => ({
      status: 409,
      body: { error: { code: 'customer_change_required', message: 'x', customer } },
    })
    hub.overrides.set('POST /api/publish/commit', asked({ from: 'Khách A', to: null }))
    const published = await cli(['push', 'trang', '--slug', 'demo'])
    expect(published.stderr).toMatch(
      /\nChưa ghi gì: khách hàng của trang đổi từ "Khách A" thành \(không có\), .+ Chạy lại kiểm tra và chọn một trong hai\.\n$/,
    )
    hub.overrides.set('POST /api/pages/demo/restore', asked({ from: null, to: 'Khách C' }))
    const restored = await cli(['restore', 'demo', old, '--json'])
    expect(restored.json().error).toMatchObject({ code: 'customer_change_required' })
    expect(restored.json().error.message).toContain('đổi từ (không có) thành "Khách C"')
  })

  it('does not send a file that changed after it was checked', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'cũ' })
    let listings = 0
    // Listed once for the plan and once more before the upload.
    hub.meanwhile.set(`GET /api/pages/demo/versions/${commit}/files`, () => {
      listings += 1
      if (listings === 2) write('trang', { 'index.html': 'khoá' })
    })
    write('trang', { 'index.html': 'sáng' }) // as many bytes as the later content
    const result = await cli(['push', 'trang', '--slug', 'demo', '--json'])
    expect(result.json().error).toMatchObject({
      code: 'file_changed',
      message: expect.stringContaining('"index.html"'),
    })
    expect(hub.writes).toEqual([])
  })

  it('does not quote a broken page.json', async () => {
    write('pages/demo', { 'page.json': '{ "title": "riêng tư', 'site/index.html': 'b' })
    const result = await cli(['push', 'pages/demo', '--slug', 'demo'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('không phải JSON hợp lệ')
    expect(result.stderr).not.toContain('riêng tư')
  })

  it('does not publish the same content twice', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    write('trang', { 'index.html': 'a' })
    const result = await cli(['push', 'trang', '--slug', 'demo'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Không có gì thay đổi')
    expect(hub.writes).toEqual([])
  })

  it('shows what a dry run would send and sends nothing', async () => {
    hub.seed('demo', {}, { 'index.html': 'cũ', 'cu.js': '1' })
    write('trang', { 'index.html': 'mới', 'them.css': 'b{}' })
    const result = await cli(['push', 'trang', '--slug', 'demo', '--title', 'Mới', '--dry-run'])
    expect(result.code).toBe(0)
    for (const line of ['+ them.css', '~ index.html', '- cu.js', 'Thông tin đổi: title', 'chưa gửi gì']) {
      expect(result.stdout).toContain(line)
    }
    expect(hub.writes).toEqual([])
    expect(hub.pages.get('demo')).toHaveLength(1)
  })

  it('says what a new page still needs, without sending anything', async () => {
    write('trang', { 'index.html': 'a' })
    const result = await cli(['push', 'trang', '--slug', 'demo', '--title', 'Trang'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('thêm thông tin: type, project')
    expect(hub.writes).toEqual([])
  })

  it('reports invalid metadata field by field', async () => {
    write('trang', { 'index.html': 'a' })
    const args = ['push', 'trang', '--slug', 'demo', '--title', 'T', '--type', 'blog', '--project', 'P']
    const result = await cli([...args, '--entry', '../x.html'])
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/- type: Tùy chọn không hợp lệ/)
    expect(result.stderr).toContain('- entry: entry không được chứa')
  })

  it('reports every problem of the files and sends nothing', async () => {
    write('trang', { 'main.html': 'a', '.env': 'KEY=1', '_worker.js': '' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.code).toBe(1)
    expect(result.json().error).toMatchObject({ code: 'invalid_site' })
    expect(result.json().error.details).toHaveLength(3)
    expect(hub.writes).toEqual([])
  })

  it('refuses links instead of following them out of the folder', async () => {
    write('ngoai', { 'bi-mat.txt': 'riêng' })
    const site = write('trang', { 'index.html': 'a' })
    symlinkSync(path.join(dir, 'ngoai'), path.join(site, 'lien-ket'), 'junction') // needs no admin rights on Windows
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('- lien-ket')
    expect(hub.requests).toEqual([])
  })

  it('leaves out nested .git folders and desktop files in any letter case and says so', async () => {
    write('trang', { 'index.html': 'a', 'anh/.git/config': 'x', 'anh/.ds_store': 'x', '__MACOSX/a': 'x' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE])
    expect(result.stderr).toContain('Bỏ qua: __MACOSX, anh/.ds_store, anh/.git')
    expect(hub.content('demo')).toEqual({ 'index.html': 'a' })
  })

  it.each(['.git/config', '.GIT'])('refuses the folder of a whole project (%s)', async (name) => {
    write('du-an', { 'index.html': 'a', [name]: 'x' })
    const result = await cli(['push', 'du-an', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.code).toBe(1)
    expect(result.json().error.code).toBe('project_folder')
    expect(hub.requests).toEqual([])
  })

  it('publishes site/ of a page folder that has .git next to it', async () => {
    const meta = { title: 'T', type: 'note', project: 'P', status: 'active' }
    write('trang', { 'page.json': JSON.stringify(meta), 'site/index.html': 'a', '.git/config': 'x' })
    expect((await cli(['push', 'trang', '--slug', 'demo'])).code).toBe(0)
    expect(hub.content('demo')).toEqual({ 'index.html': 'a' })
  })

  it('refuses hidden names, one line for each folder, except the ones web pages use', async () => {
    const kept = { 'index.html': 'a', '.nojekyll': '', '.well-known/security.txt': 'a' }
    const site = write('trang', {
      ...kept,
      '.vscode/a.json': '',
      '.vscode/b.json': '',
      'js/.cache/x': '',
      '.x.key': '',
    })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.json().error).toMatchObject({
      code: 'invalid_site',
      details: [
        expect.stringMatching(/^"\.x\.key" trông như file bí mật/),
        expect.stringMatching(/^"\.vscode" là tên ẩn/),
        expect.stringMatching(/^"js\/\.cache" là tên ẩn/),
      ],
    })
    expect(hub.writes).toEqual([])
    for (const name of ['.x.key', '.vscode', 'js']) rmSync(path.join(site, name), { recursive: true })
    expect((await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE])).code).toBe(0)
    expect(hub.content('demo')).toEqual(kept)
  })

  it('shows the real folder, the files and who can open the page before it sends anything', async () => {
    write('that/trang', { 'index.html': 'mới', 'them.css': '' })
    symlinkSync(path.join(dir, 'that'), path.join(dir, 'lien-ket'), 'junction')
    hub.seed('demo', { title: 'Trang thử' }, { 'index.html': 'cũ' })
    hub.visibility.set('demo', 'public')
    // The hub refuses: whatever is on stderr was there before the page could change.
    hub.overrides.set('POST /api/publish/commit', { status: 409, body: { error: { code: 'page_changed' } } })
    const result = await cli(['push', 'lien-ket/trang', '--slug', 'demo'])
    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr.split('\n').slice(0, 7)).toEqual([
      'Phiên bản mới của "demo": Trang thử',
      'Quyền xem: Công khai. Người khác có thể thấy nội dung mới ngay sau khi deploy',
      `Thư mục: ${path.join(dir, 'that', 'trang')}`,
      'File: 2 (5 B)',
      'So với bản hiện tại: 1 mới, 1 đổi, 0 bỏ, 0 giữ nguyên',
      '  + them.css',
      '  ~ index.html',
    ])
  })

  it.each([
    ['a page that is still private', 'demo', 'private', 'Quyền xem: Riêng tư\n'],
    ['a new page', 'moi', 'private', 'Quyền xem: Riêng tư\n'],
    ['a page the hub does not list yet', 'demo', null, 'Quyền xem: chưa rõ (trang chưa có trong danh mục của hub).'],
  ])('names the level of %s', async (_name, slug, visibility, line) => {
    hub.seed('demo', {}, { 'index.html': 'cũ' })
    if (visibility === null) hub.overrides.set('GET /api/pages', { status: 200, body: { pages: [] } })
    write('trang', { 'index.html': 'mới' })
    const result = await cli(['push', 'trang', '--slug', slug, ...NEW_PAGE, '--json'])
    expect(result.stderr).toContain(line)
    expect(result.json()).toMatchObject({ visibility, directory: path.join(dir, 'trang') })
  })

  it('does not call a new page private while the hub still lists another page of that name', async () => {
    hub.seed('demo', {}, { 'index.html': 'cũ' })
    hub.visibility.set('demo', 'public')
    hub.overrides.set('GET /api/pages/demo/meta', { status: 404, body: { error: { code: 'page_not_found' } } })
    write('trang', { 'index.html': 'mới' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--dry-run'])
    expect(result.stdout).toContain('Trang mới "demo"')
    expect(result.stdout).toContain('Quyền xem: Công khai')
  })

  it('lists every file of a new page in a dry run, but not all of a long list before a real one', async () => {
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`${10 + index}.txt`, '']))
    write('trang', { ...files, 'index.html': 'a' })
    const args = ['push', 'trang', '--slug', 'demo', ...NEW_PAGE]
    const dryRun = await cli([...args, '--dry-run'])
    expect(dryRun.stderr).toBe('')
    expect(dryRun.stdout.match(/^ {2}\+ .+$/gm)).toHaveLength(26)
    const published = await cli(args)
    expect(published.stderr.match(/^ {2}\+ .+\.txt$/gm)).toHaveLength(20)
    expect(published.stderr).toContain('  + … và 6 mục nữa')
    expect(published.stdout).toMatch(/^Đã ghi phiên bản/)
  })

  it('cleans file names for the terminal and for JSON', async () => {
    write('trang', { 'index.html': 'a', 'a\u202eb.txt': '', [`${TEST_TOKEN}.txt`]: '' })
    const args = ['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--dry-run']
    const text = await cli(args)
    expect(text.stdout).toContain('  + ab.txt\n')
    expect(text.stdout).toContain('  + [token].txt\n')
    const json = await cli([...args, '--json'])
    expect(json.stdout).toContain('a\\u202eb.txt')
    expect(json.json().files.added).toContain('a\u202eb.txt')
    expect((await cli(args.slice(0, -1))).stderr).toContain('  + [token].txt\n')
  })

  it('explains a conflict with a change made meanwhile', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    hub.overrides.set('POST /api/publish/commit', { status: 409, body: { error: { code: 'page_changed' } } })
    write('trang', { 'index.html': 'b' })
    const result = await cli(['push', 'trang', '--slug', 'demo'])
    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain('Trang vừa có thay đổi mới trên hub')
  })

  it('says that the hub gave the page away before the request failed', async () => {
    const old = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    hub.seed('demo', { customer: 'Khách B' }, { 'index.html': 'b' })
    write('trang', { 'index.html': 'c' })
    const given = 'Dù vậy, hub đã giao trang cho khách khác như đã chọn: mật khẩu và link chia sẻ cũ không còn mở được'
    const failed = (status: number, code: string) => ({ status, body: { error: { code, accessReset: 'done' } } })
    hub.overrides.set('POST /api/publish/commit', failed(409, 'commit_refused'))
    const push = ['push', 'trang', '--slug', 'demo', '--customer', 'Khách A', '--customer-change', 'transfer']
    const refused = await cli(push)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(given)
    // Whether the version was made is not known then, but the access is.
    hub.overrides.set('POST /api/publish/commit', failed(500, 'internal_error'))
    const unclear = await cli([...push, '--json'])
    expect(unclear.json().error).toMatchObject({ code: 'commit_unknown', accessReset: 'done' })
    expect(unclear.json().error.message).toContain(given)
    hub.overrides.set('POST /api/pages/demo/restore', failed(500, 'internal_error'))
    const restored = await cli(['restore', 'demo', old, '--customer-change', 'transfer', '--json'])
    expect(restored.json().error).toMatchObject({ code: 'commit_unknown', accessReset: 'done' })
    hub.overrides.set('POST /api/pages/demo/restore', failed(409, 'commit_refused'))
    expect((await cli(['restore', 'demo', old, '--customer-change', 'transfer'])).stderr).toContain(given)
    // Somebody else restored that version meanwhile: nothing was given away.
    const current = { status: 409, body: { error: { code: 'already_current' } } }
    hub.overrides.set('POST /api/pages/demo/restore', current)
    expect((await cli(['restore', 'demo', old, '--customer-change', 'transfer'])).stderr).toContain(
      'Việc giao cho khách khác chưa được thực hiện: kiểm tra quyền xem của trang trên hub.',
    )
    expect((await cli(['restore', 'demo', old, '--customer-change', 'rename'])).stderr).not.toContain(
      'chưa được thực hiện',
    )
  })

  it('says that a commit whose answer got lost may exist', async () => {
    hub.overrides.set('POST /api/publish/commit', { status: 502, body: { error: { code: 'github_error' } } })
    write('trang', { 'index.html': 'b' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.code).toBe(1)
    expect(result.json().error.code).toBe('commit_unknown')
  })

  // A slow computer needs a while for the large file.
  it('warns about secrets and addresses, most serious first, without repeating a secret or stopping', {
    timeout: 30_000,
  }, async () => {
    write('trang', {
      'a.html': `ssh ${PRIVATE_ADDRESS}`,
      'index.html': `<code>${SCANNER_BAIT}</code>`,
      'lon.json': `${' '.repeat(6 * 1024 * 1024)}${SCANNER_BAIT}`,
      'tai-lieu.pdf': SCANNER_BAIT,
      'z.txt': KEY_BAIT,
      'anh.png': SCANNER_BAIT,
    })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.code).toBe(0)
    expect(result.stderr).toContain(
      [
        'Cần xem lại nội dung trước khi đăng:',
        '  ! "z.txt" có khoá riêng (private key).',
        // Text, whatever the name says.
        '  ! "anh.png" có chuỗi giống token hoặc khoá API.',
        '  ! "index.html" có chuỗi giống token hoặc khoá API.',
        '  ! "lon.json" có chuỗi giống token hoặc khoá API.',
        `  ! "a.html" có địa chỉ IP nội bộ: ${PRIVATE_ADDRESS}.`,
        '  ! "tai-lieu.pdf" chưa được kiểm tra nội dung vì không đọc được như văn bản.',
      ].join('\n'),
    )
    expect(result.json().warnings).toEqual([
      { kind: 'private_key', path: 'z.txt', samples: [] },
      { kind: 'token', path: 'anh.png', samples: [] },
      { kind: 'token', path: 'index.html', samples: [] },
      { kind: 'token', path: 'lon.json', samples: [] },
      { kind: 'private_ip', path: 'a.html', samples: [PRIVATE_ADDRESS] },
      { kind: 'not_scanned', path: 'tai-lieu.pdf', samples: [] },
    ])
    expect(result.stdout + result.stderr).not.toContain(SCANNER_BAIT)
    expect(hub.pages.get('demo')).toHaveLength(1)
  })

  it('warns about files that did not change, too', async () => {
    hub.seed('demo', {}, { 'index.html': 'cũ', 'a.txt': SCANNER_BAIT })
    write('trang', { 'index.html': 'mới', 'a.txt': SCANNER_BAIT })
    const result = await cli(['push', 'trang', '--slug', 'demo', '--dry-run'])
    expect(result.stdout).toContain('"a.txt" có chuỗi giống token')
    expect(result.stdout).toContain('0 mới, 1 đổi, 0 bỏ, 1 giữ nguyên')
  })

  it('stops before the commit when the page gets shared during the upload', async () => {
    hub.seed('demo', {}, { 'index.html': 'cũ' })
    hub.meanwhile.set('POST /api/publish/blobs', () => hub.visibility.set('demo', 'public'))
    write('trang', { 'index.html': 'mới' })
    const args = ['push', 'trang', '--slug', 'demo']
    const stopped = await cli([...args, '--json'])
    expect(stopped.code).toBe(1)
    expect(stopped.json().error).toMatchObject({
      code: 'shared_page',
      message: expect.stringContaining('Quyền xem: Công khai'),
    })
    expect(hub.writes).toEqual(['POST /api/publish/blobs'])
    // The second run shows the new level first.
    const again = await cli(args)
    expect(again.code).toBe(0)
    expect(again.stderr).toContain('Quyền xem: Công khai')
    expect(hub.content('demo')).toEqual({ 'index.html': 'mới' })
  })

  it('shows what the hub found wrong with the files', async () => {
    const problems = [{ code: 'reserved_name', path: 'functions/a.js' }, { code: 'a_rule_of_tomorrow' }]
    hub.overrides.set('POST /api/publish/commit', {
      status: 400,
      body: { error: { code: 'invalid_site', problems } },
    })
    write('trang', { 'index.html': 'b' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.json().error).toMatchObject({
      code: 'invalid_site',
      details: [expect.stringContaining('"functions/a.js" dùng tên dành riêng')],
    })
  })

  it('says when the current version is too large to compare', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'cũ' })
    hub.overrides.set(`GET /api/pages/demo/versions/${commit}/files`, {
      status: 200,
      body: { sha: commit, truncated: true, tree: [] },
    })
    write('trang', { 'index.html': 'mới' })
    const result = await cli(['push', 'trang', '--slug', 'demo', '--dry-run'])
    expect(result.stdout).toContain('Không so sánh được với bản hiện tại')
    expect(result.stdout).not.toContain('So với bản hiện tại:')
  })

  it('does not take a strange answer for a new version', async () => {
    hub.overrides.set('POST /api/publish/commit', { status: 200, body: { commit: 'xong' } })
    write('trang', { 'index.html': 'b' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE, '--json'])
    expect(result.code).toBe(1)
    expect(result.json().error.code).toBe('commit_unknown')
  })

  it('shows progress on a terminal only', async () => {
    write('trang', { 'index.html': 'a' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE], { tty: true })
    expect(result.stderr).toContain('Đang gửi 1/1 file')
    expect(result.stderr.endsWith('\r\u001b[K')).toBe(true)
  })

  it('clears the progress line before an error', async () => {
    hub.overrides.set('POST /api/publish/blobs', { status: 413, body: { error: { code: 'too_large' } } })
    write('trang', { 'index.html': 'a' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE], { tty: true })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('\r\u001b[KHub báo lỗi too_large (413).')
  })
})

describe('docs-hub push --app-commit (a build of an app repository)', () => {
  const APP_COMMIT = '1a2b3c4d'.repeat(5)
  const build = (...args: string[]) => cli(['push', 'dist', '--slug', 'demo', '--app-commit', APP_COMMIT, ...args])

  it('publishes a version that is listed as an app build and names the commit of the app', async () => {
    hub.seed('demo', { title: 'Ứng dụng', customer: 'Khách A' }, { 'index.html': 'cũ' })
    write('dist', { 'index.html': 'mới', 'main.js': '1' })
    const result = await build()
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(`Đã ghi phiên bản ${hub.pages.get('demo')?.at(-1)?.commit}`)
    expect(hub.content('demo')).toEqual({ 'index.html': 'mới', 'main.js': '1' })
    const { versions } = (await cli(['versions', 'demo', '--json'])).json()
    expect(versions[0]).toMatchObject({ source: 'app-build', message: 'Build từ commit 1a2b3c4' })
    expect((await cli(['versions', 'demo'])).stdout).toMatch(/Build từ repo app .+Build từ commit 1a2b3c4/)
  })

  it('succeeds without a new version when the build is the same', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    write('dist', { 'index.html': 'a' })
    const result = await build()
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Không có gì thay đổi')
    expect(hub.writes).toEqual([])
  })

  it('leaves the first publish to the owner', async () => {
    write('dist', { 'index.html': 'a' })
    const result = await build(...NEW_PAGE)
    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain('Hub chưa có trang với slug này. Lần đầu, chủ sở hữu đăng trang trên hub')
    expect(hub.writes).toEqual([])
  })

  it('says the same when only the hub sees that the page is gone', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    write('dist', { 'index.html': 'b' })
    const body = { error: { code: 'page_not_found', message: 'x' } }
    hub.overrides.set('POST /api/publish/commit', { status: 404, body })
    const result = await build()
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Lần đầu, chủ sở hữu đăng trang trên hub')
  })

  const pageJson = (more: object) =>
    JSON.stringify({ title: 'Từ repo', type: 'app', project: 'Dự án A', status: 'active', ...more })

  it('stops for another customer', async () => {
    hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'a' })
    write('dist', { 'page.json': pageJson({ customer: 'Khách B' }), 'site/index.html': 'b' })
    const result = await build('--json')
    expect(result.code).toBe(1)
    expect(result.json().error).toMatchObject({
      code: 'customer_change_required',
      message: expect.stringContaining('repo ứng dụng không được đổi khách hàng'),
    })
    expect(hub.writes).toEqual([])
  })

  it('stops before a new name on syncExclude deletes the copies on the hub, and names it', async () => {
    hub.seed('demo', { sync: true }, { 'index.html': 'a' })
    hub.copies.add('demo')
    write('dist', {
      'page.json': pageJson({ sync: true, syncExclude: { localStorage: ['pin'] } }),
      'site/index.html': 'b',
    })
    const result = await build()
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/cần chủ sở hữu đồng ý.+\n {2}- localStorage:pin\n$/)
    expect(hub.writes).toEqual([])
  })

  it.each([
    ['a new version', { customer: 'Khách A' }, []],
    ['a dry run', { customer: 'Khách A' }, ['--dry-run']],
    ['a refusal', { customer: 'Khách B' }, []],
    ['the dry run of a refusal', { customer: 'Khách B' }, ['--dry-run']],
  ])('keeps the title and the customers of the page out of the log of %s', async (_case, more, args) => {
    hub.seed('demo', { title: 'Tên nội bộ', customer: 'Khách A' }, { 'index.html': 'a' })
    write('dist', { 'page.json': pageJson(more), 'site/index.html': 'b', 'site/khoa.txt': KEY_BAIT })
    const { stdout, stderr } = await build('--allow-secrets', ...args)
    expect(stdout + stderr).not.toMatch(/Tên nội bộ|Khách [AB]/)
    // What the owner has to look at is still there.
    expect(stdout + stderr).toMatch(/Quyền xem: Riêng tư\n.*~ index\.html\n.*! .*khoa\.txt/s)
  })

  it('stops when a file seems to hold a secret and lists each such file once, until that is allowed', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    write('dist', {
      'index.html': 'b',
      'khoa.txt': `${KEY_BAIT} ${SCANNER_BAIT}`,
      'main.js': SCANNER_BAIT,
      'ghi-chu.txt': PRIVATE_ADDRESS,
      'tai-lieu.pdf': '%PDF',
    })
    const stopped = await build('--json')
    expect(stopped.code).toBe(1)
    expect(stopped.json().error).toMatchObject({ code: 'secrets_found', details: ['khoa.txt', 'main.js'] })
    expect(hub.writes).toEqual([])
    expect((await build()).stderr).toMatch(/--allow-secrets.+\n {2}- khoa\.txt\n {2}- main\.js\n$/)
    // Nothing is published here, so nothing has to stop.
    expect((await build('--dry-run')).code).toBe(0)

    expect((await build('--allow-secrets')).code).toBe(0)
    expect(hub.pages.get('demo')).toHaveLength(2)
    expect(await build()).toMatchObject({ code: 0, stdout: expect.stringContaining('Không có gì thay đổi') })
  })

  it('publishes with an address or a file that nobody could look into, as before', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    write('dist', { 'index.html': PRIVATE_ADDRESS, 'tai-lieu.pdf': '%PDF' })
    expect((await build()).code).toBe(0)
  })

  it('names no customer when the hub is the one that asks', async () => {
    hub.seed('demo', {}, { 'index.html': 'a' })
    write('dist', { 'index.html': 'b' })
    const customer = { from: 'Khách A', to: null }
    const body = { error: { code: 'customer_change_required', message: 'x', customer } }
    hub.overrides.set('POST /api/publish/commit', { status: 409, body })
    const result = await build()
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Sửa khách hàng trên hub')
    expect(result.stderr).not.toContain('Khách A')
  })
})

describe('data that is never uploaded (syncExclude)', () => {
  const PIN = 'localStorage:pin'
  const CACHE = 'indexedDB:cache'
  const latest = () => hub.pages.get('demo')?.at(-1)?.meta
  /** A folder as in the content repo, with this list in page.json. */
  const folder = (syncExclude?: PageMeta['syncExclude'], sync = true) => {
    const meta = { title: 'Sổ', type: 'app', project: 'Dự án A', status: 'active', sync, syncExclude }
    write('pages/demo', { 'page.json': JSON.stringify(meta), 'site/index.html': 'mới' })
  }
  const push = (...more: string[]) => cli(['push', 'pages/demo', '--slug', 'demo', '--json', ...more])

  it('keeps a name that page.json leaves out while the page syncs, and says so', async () => {
    hub.seed('demo', { sync: true, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'cũ' })
    folder({ localStorage: [] })
    const pushed = await push()
    expect(pushed.json().syncExclude).toEqual({
      added: [],
      removed: [],
      kept: [PIN],
      deletesCopies: false,
      isPaused: false,
    })
    expect(pushed.json().metaChanges).not.toContain('syncExclude')
    expect(pushed.stderr).toContain(
      'Bản này không ghi các tên sau nhưng hub vẫn giữ trong syncExclude:\n  · localStorage:pin\nMuốn bỏ hẳn một tên: đăng một bản tắt đồng bộ ("sync": false)',
    )
    expect(latest()?.syncExclude).toEqual({ localStorage: ['pin'] })
    // The very same version again: the list in another order is no change.
    expect((await push()).json().commit).toBeNull()
  })

  it('takes a name off with a version that does not sync', async () => {
    hub.seed('demo', { sync: true, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'cũ' })
    hub.copies.add('demo')
    folder(undefined, false)
    const off = await push()
    expect(off.json()).toMatchObject({ syncExclude: { removed: [PIN], kept: [], deletesCopies: false } })
    expect(off.stderr).toContain(
      'sẽ được gửi lên hub khi trang đồng bộ lại:\n  · localStorage:pin\nTừ lúc đó các thiết bị dùng chung phần này: thiết bị mở trang sau nhận giá trị của thiết bị đã gửi trước',
    )
    expect(latest()).not.toHaveProperty('syncExclude')
    folder()
    expect((await push()).json().syncExclude).toMatchObject({ removed: [], kept: [] })
    expect(latest()).toMatchObject({ sync: true })
    expect(hub.copies.has('demo')).toBe(true)
  })

  it('keeps a name that was declared before the page syncs, when the version that turns sync on leaves it out', async () => {
    hub.seed('demo', { sync: false, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'cũ' })
    folder()
    const pushed = await push()
    expect(pushed.json().syncExclude).toMatchObject({ kept: [PIN], removed: [] })
    expect(pushed.stderr).toContain('đăng một bản tắt đồng bộ ("sync": false) đã không còn tên đó')
    expect(latest()).toMatchObject({ sync: true, syncExclude: { localStorage: ['pin'] } })
  })

  it('asks for every name when the hub has lost its note of the list', async () => {
    hub.seed('demo', { sync: true, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'cũ' })
    hub.copies.add('demo')
    hub.lostNotes.add('demo')
    folder({ indexedDB: ['cache'] })
    const refused = await push()
    expect(refused.json().error).toMatchObject({ code: 'copies_deletion_required', details: [CACHE, PIN] })
    expect(hub.writes).toEqual([])
    const pushed = await push('--delete-copies')
    expect(pushed.json().syncExclude).toMatchObject({ added: [CACHE, PIN], kept: [PIN], deletesCopies: true })
    expect(hub.copiesAnswers).toEqual([[CACHE, PIN]])
  })

  it('asks before a new name deletes the copies on the hub, and sends the names with the consent', async () => {
    hub.seed('demo', { sync: true, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'cũ' })
    hub.copies.add('demo')
    folder({ localStorage: ['pin'], indexedDB: ['cache'] })
    const refused = await push()
    expect(refused.code).toBe(1)
    expect(refused.json().error).toMatchObject({ code: 'copies_deletion_required', details: [CACHE] })
    expect(refused.json().error.message).toContain('--delete-copies')
    expect(refused.stderr).toContain('Hub xoá mọi bản dữ liệu của trang đang giữ')
    expect(refused.stderr).toContain('repo docs-hub-backup không bị xoá')
    expect(hub.writes).toEqual([])
    const pushed = await push('--delete-copies')
    expect(pushed.json().syncExclude).toMatchObject({ added: [CACHE], deletesCopies: true })
    expect(hub.copiesAnswers).toEqual([[CACHE]])
    // Without copies there is nothing to agree to, and a stray consent is for no name.
    write('pages/demo', { 'site/index.html': 'ba' })
    expect((await push('--delete-copies')).code).toBe(0)
    expect(hub.copiesAnswers).toEqual([[CACHE], undefined])
  })

  it('does not ask about the copies of a page that goes to another customer', async () => {
    hub.seed('demo', { sync: true, customer: 'Khách A' }, { 'index.html': 'cũ' })
    hub.copies.add('demo')
    folder({ localStorage: ['pin'] })
    expect((await push('--customer', 'Khách B', '--customer-change', 'rename')).json().error.code).toBe(
      'copies_deletion_required',
    )
    // An answer to a question that nobody asked is no consent: the page stays with its customer.
    expect((await push('--customer', 'Khách A', '--customer-change', 'transfer')).json().error.code).toBe(
      'copies_deletion_required',
    )
    expect(hub.writes).toEqual([])
    expect((await push('--customer', 'Khách B', '--customer-change', 'transfer')).code).toBe(0)
  })

  it('says what to do when the first copy arrives after the comparison', async () => {
    hub.seed('demo', { sync: true }, { 'index.html': 'cũ' })
    hub.meanwhile.set('GET /api/pages/demo/meta', () => hub.copies.add('demo'))
    folder({ localStorage: ['pin'] })
    const refused = await push()
    expect(refused.json().error).toMatchObject({ code: 'copies_deletion_required', details: [PIN] })
    expect(refused.json().error.message).toContain('Chưa ghi gì')
    expect(hub.pages.get('demo')).toHaveLength(1)
  })

  it('ends the pause of a page whose page.json has lost a name, also when nothing else changes', async () => {
    hub.seed('demo', { title: 'Sổ', type: 'app', sync: true }, { 'index.html': 'mới' })
    hub.missingExclusions.set('demo', [PIN])
    folder()
    const pushed = await push()
    expect(pushed.json()).toMatchObject({ metaChanges: ['syncExclude'], syncExclude: { kept: [PIN], isPaused: true } })
    expect(pushed.stderr).toContain('Đồng bộ của trang đang tạm dừng')
    expect(latest()?.syncExclude).toEqual({ localStorage: ['pin'] })
  })

  it('reports a name that only the hub knew of', async () => {
    hub.seed('demo', { sync: true }, { 'index.html': 'cũ' })
    hub.meanwhile.set('GET /api/pages/demo/meta', () => hub.missingExclusions.set('demo', [PIN]))
    folder()
    const pushed = await cli(['push', 'pages/demo', '--slug', 'demo'])
    expect(pushed.stdout).toContain('Hub vẫn giữ trong syncExclude: localStorage:pin.')
  })

  it('refuses a list that is too long together with the names that stay', async () => {
    const many = (prefix: string) => Array.from({ length: 30 }, (_, i) => `${prefix}${i}`)
    hub.seed('demo', { sync: true, syncExclude: { localStorage: many('a') } }, { 'index.html': 'cũ' })
    folder({ localStorage: many('b') })
    expect((await push()).json().error).toMatchObject({ code: 'too_many_exclusions' })
    expect(hub.writes).toEqual([])
  })

  it('a restore takes no name off, whether the page syncs or not, and asks about the ones it adds', async () => {
    const old = hub.seed('demo', { sync: true, syncExclude: { indexedDB: ['cache'] } }, { 'index.html': 'một' })
    hub.seed('demo', { sync: false, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'hai' })
    hub.copies.add('demo')
    const refused = await cli(['restore', 'demo', old, '--json'])
    expect(refused.json().error).toMatchObject({ code: 'copies_deletion_required', details: [CACHE] })
    expect(hub.writes).toEqual([])
    const restored = await cli(['restore', 'demo', old, '--json', '--delete-copies'])
    expect(restored.json().syncExclude).toMatchObject({ added: [CACHE], kept: [PIN], deletesCopies: true })
    expect(latest()?.syncExclude).toEqual({ localStorage: ['pin'], indexedDB: ['cache'] })
    expect(hub.copiesAnswers).toEqual([[CACHE]])
  })

  it('asks about every name of the old version when page.json of the current one is broken', async () => {
    const old = hub.seed('demo', { sync: true, syncExclude: { localStorage: ['pin'] } }, { 'index.html': 'một' })
    hub.seed('demo', { sync: true }, { 'index.html': 'hai' })
    hub.overrides.set('GET /api/pages/demo/meta', { status: 409, body: { error: { code: 'invalid_meta' } } })
    const refused = await cli(['restore', 'demo', old, '--json'])
    expect(refused.json().error).toMatchObject({ code: 'copies_deletion_required', details: [PIN] })
    expect((await cli(['restore', 'demo', old, '--delete-copies'])).code).toBe(0)
    expect(hub.copiesAnswers).toEqual([[PIN]])
  })
})

describe('docs-hub list, versions, restore', () => {
  it('lists pages and searches without accents', async () => {
    hub.seed('may-chu', { title: 'Cài đặt\u001b[31m máy chủ' }, { 'index.html': 'a' })
    hub.seed('khac', { title: 'Trang khác' }, { 'index.html': 'a' })
    expect((await cli(['list'])).stdout.trim().split('\n')).toHaveLength(3)
    const found = await cli(['list', '--search', 'cai dat'])
    expect(found.stdout).toMatch(/may-chu {2}Ghi chú +Đang dùng +Riêng tư +Dự án A +Cài đặt/)
    expect(found.stdout).not.toContain('Trang khác')
    expect(found.stdout).not.toContain('\u001b')
    const json = (await cli(['list', '--search', 'cai dat', '--json'])).json()
    expect(json.pages).toMatchObject([{ slug: 'may-chu', visibility: 'private' }])
  })

  it('restores an older version found in the list, with times in Vietnam', async () => {
    vi.stubEnv('TZ', 'America/New_York')
    const first = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai' }, 'Bản hai')
    const listed = await cli(['versions', 'demo'])
    expect(listed.stdout).toMatch(/05\/11\/2026 09:30 +Hub +Đang chạy +\(hiện tại\) Bản hai/)
    expect(listed.stdout).toMatch(new RegExp(`^${first} .+Đã từng chạy +Bản đầu$`, 'm'))
    const result = await cli(['restore', 'demo', first])
    expect(result.code).toBe(0)
    expect(hub.content('demo')).toEqual({ 'index.html': 'một' })
    expect(hub.pages.get('demo')).toHaveLength(3)
  })

  it('calls no version on a later page of the list the running one', async () => {
    hub.seed('demo', {}, { 'index.html': 'một' })
    const listed = await cli(['versions', 'demo', '--page', '2'])
    expect(listed.stdout).toContain('Đã từng chạy')
    expect(listed.stdout).not.toContain('Đang chạy')
  })

  it('calls no version of a page that is taken down the running one', async () => {
    hub.seed('demo', {}, { 'index.html': 'một' })
    hub.visibility.set('demo', 'gone')
    const listed = await cli(['versions', 'demo'])
    expect(listed.stdout).toContain('Đã từng chạy')
    expect(listed.stdout).not.toContain('Đang chạy')
  })

  it('asks what another customer means before a restore, and sends the answer', async () => {
    const old = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'một' })
    hub.seed('demo', { customer: 'Khách B' }, { 'index.html': 'hai' })
    hub.visibility.set('demo', 'gone')
    const refused = await cli(['restore', 'demo', old])
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(
      'Bản cũ thuộc khách hàng khác: bản cũ ghi "Khách A", trang hiện ghi "Khách B". Cần chọn một trong hai:',
    )
    // A page that is taken down stays so.
    expect(refused.stderr).toContain(
      '  ? Giao cho khách khác (transfer): hub xoá mật khẩu, thu hồi mọi link chia sẻ và xoá dữ liệu ứng dụng đã lưu của trang; không hoàn tác được.',
    )
    expect(refused.stderr).toContain('Chạy lại với --customer-change rename hoặc --customer-change transfer.')
    expect((await cli(['restore', 'demo', old, '--customer-change', 'maybe'])).code).toBe(2)
    expect(hub.writes).toEqual([])

    const restored = await cli(['restore', 'demo', old, '--customer-change', 'transfer', '--json'])
    expect(restored.json()).toMatchObject({ customerChange: { from: 'Khách B', to: 'Khách A', as: 'transfer' } })
    expect(hub.customerAnswers).toEqual(['transfer'])
    expect(hub.shownNames).toEqual([{ from: 'Khách B', to: 'Khách A' }])
    expect(hub.content('demo')).toEqual({ 'index.html': 'một' })
  })

  it('looks into a file that comes back into the site from elsewhere in the page folder', async () => {
    const old = hub.seed('demo', {}, { 'index.html': 'một', 'config.txt': SCANNER_BAIT })
    const current = hub.seed('demo', {}, { 'index.html': 'hai' })
    // The current version keeps the same content next to site/, where it is not part of the page.
    const meta = { title: 'demo', type: 'note', project: 'Dự án A', status: 'active' }
    const tree = [
      { path: 'page.json', type: 'blob', sha: hub.store(JSON.stringify(meta)) },
      { path: 'config.txt', type: 'blob', sha: hub.store(SCANNER_BAIT) },
      { path: 'site/index.html', type: 'blob', sha: hub.store('hai') },
    ]
    const body = { sha: current, truncated: false, tree }
    hub.overrides.set(`GET /api/pages/demo/versions/${current}/files`, { status: 200, body })
    const restored = await cli(['restore', 'demo', old])
    expect(restored.stderr).toContain('  ! "config.txt" có chuỗi giống token hoặc khoá API.')
  })

  it('compares with the newest version also when the catalog does not list the page yet', async () => {
    const old = hub.seed('demo', {}, { 'index.html': 'một' })
    const newest = hub.seed('demo', {}, { 'index.html': 'hai', 'them.html': 'a' })
    hub.uncatalogued.add('demo')
    expect((await cli(['restore', 'demo', newest, '--json'])).json().error.code).toBe('already_current')
    const restored = await cli(['restore', 'demo', old, '--json'])
    expect(restored.json()).toMatchObject({ visibility: null, files: { removed: ['them.html'] } })
    expect(restored.stderr).toContain('Quyền xem: chưa rõ')
  })

  it('stops when a new version arrives between the comparison and the restore', async () => {
    const old = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai' })
    hub.meanwhile.set(`GET /api/pages/demo/versions/${old}/files`, () => {
      hub.seed('demo', {}, { 'index.html': 'ba' })
    })
    const result = await cli(['restore', 'demo', old, '--json'])
    expect(result.json().error).toMatchObject({ code: 'page_changed' })
    expect(hub.writes).toEqual([])
  })

  it('explains a commit that GitHub refuses', async () => {
    const old = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai' })
    hub.overrides.set('POST /api/pages/demo/restore', { status: 409, body: { error: { code: 'commit_refused' } } })
    const result = await cli(['restore', 'demo', old])
    expect(result.stderr).toContain('GitHub không cho hub ghi vào nhánh main của repo nội dung nên chưa ghi gì.')
  })

  it('shows what a restore changes before it restores', async () => {
    const commit = hub.seed(
      'demo',
      { title: 'Trang cũ', summary: 'Mô tả' },
      { 'index.html': 'một', 'a.txt': SCANNER_BAIT, 'anh.png': 'x', 'z.txt': KEY_BAIT },
    )
    hub.seed('demo', { title: 'Trang mới' }, { 'index.html': 'hai', 'them.html': '', 'z.txt': KEY_BAIT })
    hub.visibility.set('demo', 'link')
    // The hub refuses: whatever is on stderr was there before the page could change.
    hub.overrides.set('POST /api/pages/demo/restore', { status: 409, body: { error: { code: 'head_moved' } } })
    const result = await cli(['restore', 'demo', commit])
    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr.split('\n').slice(0, -1)).toEqual([
      `Khôi phục "demo" về bản ${commit.slice(0, 7)}: Trang cũ`,
      'Quyền xem: Link chia sẻ. Người khác có thể thấy nội dung mới ngay sau khi deploy',
      expect.stringMatching(/^File: 4 \(/),
      'So với bản hiện tại: 2 mới, 1 đổi, 1 bỏ, 1 giữ nguyên',
      '  + a.txt',
      '  + anh.png',
      '  ~ index.html',
      '  - them.html',
      'Thông tin đổi: summary, title',
      'Cần xem lại nội dung trước khi khôi phục:',
      // Only what the current version does not have.
      '  ! "a.txt" có chuỗi giống token hoặc khoá API.',
      expect.stringContaining('Repo nội dung đang có thay đổi liên tục'),
    ])
  })

  it('gives the same facts about a restore as JSON', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai', 'them.css': '' })
    const result = await cli(['restore', 'demo', commit, '--json'])
    expect(result.json()).toMatchObject({
      restoredFrom: commit,
      commit: hub.pages.get('demo')?.at(-1)?.commit,
      visibility: 'private',
      metaChanges: [],
      files: { total: 1, changed: ['index.html'], removed: ['them.css'] },
      warnings: [],
    })
  })

  it('refuses to restore the current version, or one without a usable page.json', async () => {
    const broken = hub.seed('demo', {}, { 'index.html': 'một' })
    const current = hub.seed('demo', {}, { 'index.html': 'hai' })
    expect((await cli(['restore', 'demo', current, '--json'])).json().error.code).toBe('already_current')
    const page = [{ path: 'page.json', type: 'blob', sha: hub.store('{ "title": 1 }') }]
    const body = { sha: broken, truncated: false, tree: page }
    hub.overrides.set(`GET /api/pages/demo/versions/${broken}/files`, { status: 200, body })
    expect((await cli(['restore', 'demo', broken, '--json'])).json().error.code).toBe('invalid_version')
    expect(hub.writes).toEqual([])
  })

  it('brings back a page that was deleted, and one whose page.json is broken', async () => {
    const commit = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'một' })
    const current = hub.seed('demo', { customer: 'Khách A' }, { 'index.html': 'hai' })
    const files = `GET /api/pages/demo/versions/${current}/files`
    const page = [{ path: 'page.json', type: 'blob', sha: hub.store('{') }]
    hub.overrides.set(files, { status: 200, body: { sha: current, truncated: false, tree: page } })
    const repaired = await cli(['restore', 'demo', commit, '--json'])
    expect(repaired.json()).toMatchObject({ files: { added: ['index.html'] }, metaChanges: [] })

    const newest = hub.pages.get('demo')?.at(-1)?.commit
    hub.overrides.set(`GET /api/pages/demo/versions/${newest}/files`, {
      status: 404,
      body: { error: { code: 'version_not_found' } },
    })
    hub.overrides.set('GET /api/pages', { status: 200, body: { pages: [] } })
    hub.overrides.delete(files)
    const back = await cli(['restore', 'demo', current, '--json'])
    expect(back.json()).toMatchObject({ visibility: 'private', files: { total: 1, removed: [] } })
    expect(hub.content('demo')).toEqual({ 'index.html': 'hai' })
  })

  it('says when a version has too many files to compare or to look into', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'một' })
    const current = hub.seed('demo', {}, { 'index.html': 'hai' })
    const cut = { sha: current, truncated: true, tree: [] }
    hub.overrides.set(`GET /api/pages/demo/versions/${current}/files`, { status: 200, body: cut })
    const restored = await cli(['restore', 'demo', commit])
    expect(restored.stderr).toContain('Không so sánh được với bản hiện tại')

    const files = Array.from({ length: PUBLISH_MAX_FILES + 1 }, (_, index) => {
      return { path: `site/${index}.txt`, type: 'blob', sha: hub.store(`${index}`) }
    })
    const meta = { title: 'T', type: 'note', project: 'P', status: 'active' }
    const tree = [{ path: 'page.json', type: 'blob', sha: hub.store(JSON.stringify(meta)) }, ...files]
    const large = hub.seed('khac', {}, { 'index.html': 'a' })
    hub.seed('khac', {}, { 'index.html': 'b' })
    const body = { sha: large, truncated: false, tree }
    hub.overrides.set(`GET /api/pages/khac/versions/${large}/files`, { status: 200, body })
    const refused = await cli(['restore', 'khac', large, '--json'])
    expect(refused.json().error.code).toBe('too_many_files')
    expect(hub.writes).toEqual(['POST /api/pages/demo/restore'])
  })

  it('does not restore when a file could not be fetched for the check', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai' })
    const busy = { status: 429, body: { error: { code: 'github_busy' } } }
    hub.overrides.set(`GET /api/blobs/${hub.store('một')}`, busy)
    expect((await cli(['restore', 'demo', commit, '--json'])).json().error.code).toBe('github_busy')
    expect(hub.writes).toEqual([])
  })

  it('does not restore when the page gets shared while the files are checked', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai' })
    hub.meanwhile.set(`GET /api/blobs/${hub.store('một')}`, () => hub.visibility.set('demo', 'public'))
    const result = await cli(['restore', 'demo', commit, '--json'])
    expect(result.json().error).toMatchObject({ code: 'shared_page' })
    expect(hub.writes).toEqual([])
  })

  it('says that a restore whose answer got lost may be done', async () => {
    const commit = hub.seed('demo', {}, { 'index.html': 'một' })
    hub.seed('demo', {}, { 'index.html': 'hai' })
    hub.overrides.set('POST /api/pages/demo/restore', { status: 503, body: null })
    const result = await cli(['restore', 'demo', commit, '--json'])
    expect(result.code).toBe(1)
    expect(result.json().error.code).toBe('commit_unknown')
  })

  it('reports a page that does not exist', async () => {
    const result = await cli(['versions', 'khong-co'])
    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain('Không có trang này')
  })
})

describe('the hub connection', () => {
  it('says clearly that a revoked token is refused', async () => {
    hub.revoked = true
    write('trang', { 'index.html': 'a' })
    const result = await cli(['push', 'trang', '--slug', 'demo', ...NEW_PAGE])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Hub từ chối token (401): token sai hoặc đã bị thu hồi')
    expect(hub.writes).toEqual([])
  })

  it('never follows a redirect with the token', async () => {
    const other = await new FakeHub().start()
    try {
      hub.overrides.set('GET /api/pages', { status: 302, headers: { Location: `${other.url}/api/pages` } })
      const result = await cli(['list'])
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('chuyển hướng (302)')
      expect(other.requests).toEqual([])
    } finally {
      await other.stop()
    }
  })

  it('refuses answers that do not match the contract', async () => {
    hub.overrides.set('GET /api/pages', { status: 200, body: { pages: [{ slug: 'demo' }] } })
    expect((await cli(['list', '--json'])).json().error.code).toBe('bad_response')
  })

  it('reports an unreachable hub', async () => {
    const stopped = await new FakeHub().start()
    const { env } = stopped
    await stopped.stop()
    const result = await cli(['list'], { env })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Không kết nối được tới hub')
  })

  it.each([
    ['nothing set', {}, 'DOCS_HUB_URL và DOCS_HUB_TOKEN'],
    [
      'plain http',
      { DOCS_HUB_URL: 'http://hub.example.test', DOCS_HUB_TOKEN: TEST_TOKEN },
      'DOCS_HUB_URL không hợp lệ',
    ],
    ['swapped variables', { DOCS_HUB_URL: TEST_TOKEN, DOCS_HUB_TOKEN: 'https://hub.example.test' }, 'DOCS_HUB_URL'],
    ['another kind of token', { DOCS_HUB_URL: 'https://hub.example.test', DOCS_HUB_TOKEN: 'a\nb' }, 'không đúng dạng'],
  ])('refuses a wrong environment: %s', async (_name, env: Record<string, string>, message) => {
    const result = await cli(['list'], { env })
    expect(result.code).toBe(2)
    expect(result.stderr).toContain(message)
  })
})

describe('the command line', () => {
  it.each([
    ['as an option', ['list', '--token', TEST_TOKEN]],
    ['as an option with the value attached', ['list', `--token=${TEST_TOKEN}`]],
    ['anywhere else', ['push', TEST_TOKEN]],
  ])('refuses a token %s', async (_name, args) => {
    const result = await cli(args)
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('thu hồi')
    expect(hub.requests).toEqual([])
  })

  it.each([
    ['no command', [], 'Thiếu tên lệnh'],
    ['an unknown command', ['xoa'], 'Không có lệnh này'],
    ['an unknown option', ['list', '--loc', 'x'], 'Không có tham số --loc'],
    ['an option without its value', ['list', '--search'], 'Tham số --search thiếu hoặc sai giá trị'],
    ['a missing argument', ['restore', 'demo'], '<slug> <commit>'],
    ['a short commit', ['restore', 'demo', 'abc1234'], 'đủ 40 ký tự'],
    ['a missing slug', ['push', '.'], 'Thiếu --slug'],
    ['an invalid slug', ['push', '.', '--slug', '../x'], `Slug không hợp lệ: 1–${MAX_SLUG_LENGTH} ký tự`],
    ['a slug that is too long', ['push', '.', '--slug', 'a'.repeat(MAX_SLUG_LENGTH + 1)], 'Slug không hợp lệ'],
    ['a missing folder', ['push', 'khong-co', '--slug', 'demo'], 'Không có thư mục'],
    ['a short commit of the app', ['push', '.', '--slug', 'demo', '--app-commit', '1a2b3c4'], 'đủ 40 ký tự'],
    ['a leave for secrets outside an app build', ['push', '.', '--slug', 'demo', '--allow-secrets'], '--app-commit'],
  ])('explains %s', async (_name, args, message) => {
    const result = await cli(args)
    expect(result).toMatchObject({ code: 2, stdout: '' })
    expect(result.stderr).toContain(message)
    expect(hub.requests).toEqual([])
  })

  it('prints the help without any configuration', async () => {
    const result = await cli(['push', '--help'], { env: {} })
    expect(result).toMatchObject({ code: 0, stderr: '' })
    expect(result.stdout).toContain('docs-hub push <thư-mục> --slug <slug>')
  })
})
