import { SITE_MAX_FILE_BYTES, SYNC_TAG_BYTES } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { siteErrorsOf } from './site-errors'

const OFF = { entry: 'index.html', spa: false, sync: false }
const ON = { ...OFF, sync: true }
const files = (...paths: string[]) => paths.map((path) => ({ path, size: 10 }))
const many = files('index.html', ...Array.from({ length: 500 }, (_, index) => `anh/${index}.png`))

describe('siteErrorsOf', () => {
  it('says that a page with the service worker of Angular cannot sync', () => {
    const worker = files('index.html', 'ngsw.json')
    expect(siteErrorsOf(worker, ON, OFF)).toEqual({
      sync: 'Không bật được đồng bộ dữ liệu vì trang có service worker Angular ("ngsw.json").',
    })
    expect(siteErrorsOf(worker, OFF, ON)).toEqual({})
    expect(siteErrorsOf(files('index.html', 'sw.js'), ON, OFF)).toEqual({})
  })

  it('says at the switch what else keeps the hub from turning sync on, and nothing when it stays or goes off', () => {
    expect(siteErrorsOf(many, ON, OFF).sync).toMatch(/^Hub không bật được mục này\. Quá nhiều file/)
    expect(siteErrorsOf(many, OFF, ON)).toEqual({})
    expect(siteErrorsOf(files('index.html', 'khoa.pem'), ON, OFF).sync).toContain('"khoa.pem" trông như file bí mật')
    expect(siteErrorsOf(many, ON, ON)).toEqual({})
    expect(siteErrorsOf(many, { ...ON, syncExclude: { localStorage: ['pin'] } }, ON)).toEqual({})
  })

  it('finds an HTML file without room for the tag, also when only the list gets longer', () => {
    const full = [{ path: 'index.html', size: SITE_MAX_FILE_BYTES - SYNC_TAG_BYTES }]
    const listed = { ...ON, syncExclude: { localStorage: ['pin'] } }
    const error = { sync: '"index.html" gần 25 MiB nên không còn chỗ để gắn phần đồng bộ.' }
    expect(siteErrorsOf(full, ON, OFF)).toEqual({})
    expect(siteErrorsOf(full, listed, ON)).toEqual(error)
    expect(siteErrorsOf(full, listed, OFF)).toEqual(error)
    expect(siteErrorsOf(full, listed, listed)).toEqual({})
  })

  it('still names the first page and the app mode at their own fields', () => {
    expect(siteErrorsOf(files('a.html', '404.html'), { entry: 'b.html', spa: true, sync: false }, OFF)).toEqual({
      entry: 'Không có file mở đầu tiên "b.html" (phân biệt hoa thường).',
      spa: 'Ứng dụng một trang cần file mở đầu tiên là "index.html".',
    })
  })
})
