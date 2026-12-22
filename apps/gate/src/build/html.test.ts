import { describe, expect, it } from 'vitest'
import { injectSyncScript, SYNC_SCRIPT_TAG, syncScriptTag, UnsupportedEncodingError } from './html.ts'

const TAG = SYNC_SCRIPT_TAG
const BOM = Buffer.from([0xef, 0xbb, 0xbf])

function inject(html: string | Buffer): string {
  const input = typeof html === 'string' ? Buffer.from(html, 'utf8') : html
  return Buffer.from(injectSyncScript(input)).toString('utf8')
}

/** Removes the first occurrence of the tag, so the rest can be compared byte for byte. */
function withoutTag(output: Uint8Array): Buffer {
  const buffer = Buffer.from(output)
  const at = buffer.indexOf(TAG)
  expect(at).toBeGreaterThanOrEqual(0)
  return Buffer.concat([buffer.subarray(0, at), buffer.subarray(at + TAG.length)])
}

describe('injectSyncScript', () => {
  it('uses the /__hub/sync.js path', () => {
    expect(TAG).toBe('<script src="/__hub/sync.js"></script>')
  })

  it('inserts the tag right after <head>', () => {
    const html =
      '<!DOCTYPE html>\n<html lang="vi">\n<head>\n<meta charset="utf-8">\n<title>A</title>\n</head>\n<body></body>\n</html>\n'
    expect(inject(html)).toBe(
      `<!DOCTYPE html>\n<html lang="vi">\n<head>${TAG}\n<meta charset="utf-8">\n<title>A</title>\n</head>\n<body></body>\n</html>\n`,
    )
  })

  it('matches <HEAD> with attributes, ignoring > inside quoted values', () => {
    const html = '<!doctype html><HTML><HEAD data-x="a>b" data-y=\'c>d\'><title>A</title></HEAD></HTML>'
    expect(inject(html)).toBe(
      `<!doctype html><HTML><HEAD data-x="a>b" data-y='c>d'>${TAG}<title>A</title></HEAD></HTML>`,
    )
  })

  it('does not treat <header> as <head>', () => {
    const html = '<!DOCTYPE html>\n<header>Tiêu đề</header>\n'
    expect(inject(html)).toBe(`<!DOCTYPE html>\n${TAG}<header>Tiêu đề</header>\n`)
  })

  it('skips a comment that mentions <head> before the real one', () => {
    const html = '<!DOCTYPE html><!-- <head> is below --><html><head><title>A</title></head></html>'
    expect(inject(html)).toBe(`<!DOCTYPE html><!-- <head> is below --><html><head>${TAG}<title>A</title></head></html>`)
  })

  it.each(['<!-->', '<!--->', '<!---->'])('treats %s as a complete comment', (comment) => {
    const html = `${comment}<!DOCTYPE html><html><head><title>A</title></head><body>--></body></html>`
    expect(inject(html)).toBe(
      `${comment}<!DOCTYPE html><html><head>${TAG}<title>A</title></head><body>--></body></html>`,
    )
  })

  it('skips a processing instruction before the document', () => {
    expect(inject('<?xml version="1.0"?>\n<html><head></head></html>')).toBe(
      `<?xml version="1.0"?>\n<html><head>${TAG}</head></html>`,
    )
  })

  it('without <head>: inserts after the doctype and <html> tag', () => {
    const html = '<!DOCTYPE html>\n<html lang="vi">\n<title>A</title>\n<p>Nội dung</p>\n'
    expect(inject(html)).toBe(`<!DOCTYPE html>\n<html lang="vi">\n${TAG}<title>A</title>\n<p>Nội dung</p>\n`)
  })

  it('without <head> or doctype: inserts at the start', () => {
    expect(inject('<p>Xin chào</p>')).toBe(`${TAG}<p>Xin chào</p>`)
    expect(inject('Chỉ có chữ')).toBe(`${TAG}Chỉ có chữ`)
    expect(inject('')).toBe(TAG)
  })

  it('without <head>: never inserts inside a later <script> containing "<head>"', () => {
    const html = '<!DOCTYPE html><html><title>A</title><script>const s = "<head>"</script></html>'
    expect(inject(html)).toBe(`<!DOCTYPE html><html>${TAG}<title>A</title><script>const s = "<head>"</script></html>`)
  })

  it('stops at an unterminated construct instead of guessing', () => {
    expect(inject('<!-- never closed <head>')).toBe(`${TAG}<!-- never closed <head>`)
    expect(inject('<!DOCTYPE html><head data-x="a>')).toBe(`<!DOCTYPE html>${TAG}<head data-x="a>`)
  })

  it('keeps a UTF-8 BOM first when the file has <head>', () => {
    const input = Buffer.concat([BOM, Buffer.from('<!DOCTYPE html><html><head><title>A</title></head></html>')])
    const output = Buffer.from(injectSyncScript(input))
    expect(output.subarray(0, 3)).toEqual(BOM)
    expect(output.subarray(3).toString('utf8')).toBe(`<!DOCTYPE html><html><head>${TAG}<title>A</title></head></html>`)
  })

  it('keeps a UTF-8 BOM first when the file has no <head>', () => {
    const input = Buffer.concat([BOM, Buffer.from('<p>Xin chào</p>')])
    const output = Buffer.from(injectSyncScript(input))
    expect(output.subarray(0, 3)).toEqual(BOM)
    expect(output.subarray(3).toString('utf8')).toBe(`${TAG}<p>Xin chào</p>`)
  })

  it('keeps every other byte: CRLF, Vietnamese text and invalid UTF-8', () => {
    const input = Buffer.concat([
      Buffer.from('<!DOCTYPE html>\r\n<html>\r\n<head>\r\n<title>Sổ tay vận hành</title>\r\n</head>\r\n<body>'),
      Buffer.from([0xff, 0xc3, 0x28, 0x80]),
      Buffer.from('</body>\r\n</html>'),
    ])
    const output = injectSyncScript(input)
    expect(output.length).toBe(input.length + TAG.length)
    expect(Buffer.compare(withoutTag(output), input)).toBe(0)
  })

  it('is idempotent', () => {
    for (const html of ['<html><head><title>A</title></head></html>', '<!DOCTYPE html><p>A</p>', '']) {
      const once = injectSyncScript(Buffer.from(html))
      expect(Buffer.compare(Buffer.from(injectSyncScript(once)), Buffer.from(once))).toBe(0)
    }
  })

  it('takes the tag with the exclusions of the page, once, and before a tag that came with the file', () => {
    const tag = syncScriptTag({ localStorage: ['nháp > "1"'] })
    expect(tag).toMatch(/^<script src="\/__hub\/sync\.js" data-sync-exclude="[^"<>]+"><\/script>$/)
    const html = Buffer.from('<!DOCTYPE html><html><head><title>A</title></head></html>')
    const once = injectSyncScript(html, tag)
    expect(Buffer.from(once).toString()).toBe(`<!DOCTYPE html><html><head>${tag}<title>A</title></head></html>`)
    expect(injectSyncScript(once, tag)).toBe(once)
    // A page saved from the browser and published again: the first of the two tags is the one that runs.
    expect(Buffer.from(injectSyncScript(injectSyncScript(html), tag)).toString()).toContain(`<head>${tag}${TAG}`)
  })

  it('rejects UTF-16 documents with and without BOM', () => {
    const text = '<html><head></head></html>'
    expect(() => injectSyncScript(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))).toThrow(
      UnsupportedEncodingError,
    )
    expect(() => injectSyncScript(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le')]))).toThrow(
      UnsupportedEncodingError,
    )
    expect(() => injectSyncScript(Buffer.from(text, 'utf16le'))).toThrow(UnsupportedEncodingError)
  })

  it('handles a 20 MiB file with a data URI body and one with a 1 MiB comment before <head>', () => {
    const head = Buffer.from(
      '<!DOCTYPE html>\n<html lang="vi">\n<head><meta charset="utf-8"></head>\n<body><img src="data:image/png;base64,',
    )
    const filler = Buffer.alloc(20 * 1024 * 1024, 'A')
    const tail = Buffer.from('"></body></html>\n')
    const large = Buffer.concat([head, filler, tail])
    const output = Buffer.from(injectSyncScript(large))
    const at = head.indexOf('<head>') + '<head>'.length
    expect(output.subarray(at, at + TAG.length).toString()).toBe(TAG)
    expect(Buffer.compare(output.subarray(at + TAG.length), large.subarray(at))).toBe(0)

    const comment = Buffer.concat([
      Buffer.from('<!DOCTYPE html><!--'),
      Buffer.alloc(1024 * 1024, '-'),
      Buffer.from('-->'),
    ])
    const commented = Buffer.concat([comment, Buffer.from('<html><head><title>A</title></head></html>')])
    const result = Buffer.from(injectSyncScript(commented))
    const headEnd = commented.lastIndexOf('<head>') + '<head>'.length
    expect(result.subarray(headEnd, headEnd + TAG.length).toString()).toBe(TAG)
    expect(Buffer.compare(withoutTag(result), commented)).toBe(0)
  })
})
