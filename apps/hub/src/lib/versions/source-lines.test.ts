import { describe, expect, it } from 'vitest'
import { isFormatted, type SourceKind, shortenDataUris, toSourceLines } from './source-lines'

const texts = (raw: string, kind: SourceKind) => toSourceLines(raw, kind).map((line) => line.text)
/** Invented base64: `length` characters that differ by `seed`. */
const base64 = (length: number, seed = 'A') => seed.repeat(length)

describe('shortenDataUris', () => {
  it('names a picture by type, size and hash', () => {
    const { text } = shortenDataUris(`<img src="data:image/png;base64,${base64(4096)}" alt="x">`)
    expect(text).toMatch(/^<img src="\[data:image\/png 3,0 KB #[0-9a-f]{10}\]" alt="x">$/)
  })

  it('gives the same picture the same name and another picture another one', () => {
    const name = (payload: string) => shortenDataUris(`data:image/png;base64,${payload}`).text
    expect(name(base64(400))).toBe(name(base64(400)))
    expect(name(`${base64(399)}B`)).not.toBe(name(base64(400)))
  })

  it('reads parameters and upper case, and leaves short or other data URIs alone', () => {
    expect(shortenDataUris(`url(DATA:font/woff2;charset=utf-8;BASE64,${base64(100)})`).text).toMatch(
      /^url\(\[data:font\/woff2 75 B #/,
    )
    for (const raw of ['data:image/gif;base64,R0lGODlhAQAB', `data:text/plain,${base64(200)}`, 'data: 1; base64,']) {
      expect(shortenDataUris(raw).text).toBe(raw)
    }
  })

  it('takes a payload of megabytes', () => {
    const raw = `<p>${'á'}</p>data:image/png;base64,${base64(8_000_000)}`
    expect(shortenDataUris(raw).text.length).toBeLessThan(100)
  })
})

describe('toSourceLines', () => {
  it('keeps lines that are already readable', () => {
    const raw = '<ul>\n  <li>Một <b>hai</b> <a href="#x">ba</a></li>\n\n  <li>Bốn</li>\n</ul>\n'
    expect(texts(raw, 'markup')).toEqual([
      '<ul>',
      '  <li>Một <b>hai</b> <a href="#x">ba</a></li>',
      '',
      '  <li>Bốn</li>',
      '</ul>',
    ])
  })

  it('puts each block of minified HTML on its own line', () => {
    const raw =
      '<div class="a"><h1>Tên</h1><ul><li>Một <b>hai</b></li><li>Ba</li></ul><img src="x.png"><p>Hết</p></div>'
    expect(texts(raw, 'markup')).toEqual([
      '<div class="a">',
      '<h1>Tên</h1>',
      '<ul>',
      '<li>Một <b>hai</b></li>',
      '<li>Ba</li>',
      '</ul>',
      '<img src="x.png">',
      '<p>Hết</p>',
      '</div>',
    ])
  })

  it('breaks long scripts and styles inside HTML at statements, and goes on with HTML after them', () => {
    const script = `const a = 1;${'const item = { x: 1 };'.repeat(20)}if (a < b) { run() }`
    const lines = texts(`<p>a</p><script>${script}</script><p>b</p><p>c</p>`, 'markup')
    expect(lines.slice(0, 5)).toEqual([
      '<p>a</p>',
      '<script>const a = 1;',
      'const item = {',
      ' x: 1 };',
      'const item = {',
    ])
    expect(lines.slice(-2)).toEqual(['<p>b</p>', '<p>c</p>'])
  })

  it('reads a script that spans lines as code, not as HTML', () => {
    const raw = '<script>\nconst html = "<div><p>x</p></div>";\n</script>\n<div><p>y</p></div>'
    expect(texts(raw, 'markup')).toEqual([
      '<script>',
      'const html = "<div><p>x</p></div>";',
      '</script>',
      '<div>',
      '<p>y</p>',
      '</div>',
    ])
  })

  it('breaks minified CSS and JSON but not short code lines or plain text', () => {
    const css = '.a{color:red;margin:0}'.repeat(20)
    expect(texts(css, 'code').slice(0, 3)).toEqual(['.a{', 'color:red;', 'margin:0}'])
    expect(texts('for (let i = 0; i < 3; i++) { run(i); }', 'code')).toHaveLength(1)
    expect(texts(css, 'plain')).toHaveLength(1)
  })

  it('reads CRLF and a missing last line break', () => {
    expect(texts('a\r\nb\r\n', 'plain')).toEqual(['a', 'b'])
    expect(texts('a\nb', 'plain')).toEqual(['a', 'b'])
    expect(texts('', 'markup')).toEqual([])
  })

  it.each([
    ['<p>a</p><p>b</p>\n<p>c</p>', true],
    ['<p>a</p>\r\n<p>b</p>', false],
    ['<p>a</p>\n', false],
    ['', false],
  ])('knows whether it added line breaks: %j', (raw, formatted) => {
    expect(isFormatted(raw, toSourceLines(raw, 'markup'))).toBe(formatted)
  })

  it('covers the whole original text, so nothing can go missing unseen', () => {
    const picture = `data:image/png;base64,${base64(300, 'Qk')}`
    const raw = [
      `\ufeff<!doctype html><html><head><style>${'.a{b:c}'.repeat(40)}</style></head>\r\n`,
      `<body><img src="${picture}"><p>Chữ</p>  <img src="${picture}">\t\n\n`,
      `<!-- ghi chú --><script>${`const x = "${picture}";`.repeat(12)}</script></body></html>   `,
    ].join('')
    for (const kind of ['markup', 'code', 'plain'] as const) {
      const lines = toSourceLines(raw, kind)
      expect(lines.map((line) => raw.slice(line.start, line.end)).join('')).toBe(raw)
      for (const line of lines) {
        expect(shortenDataUris(raw.slice(line.start, line.end)).text.replace(/\r?\n$/, '')).toBe(line.text)
      }
    }
  })

  it('stays fast on a long text without tags and on one line with thousands of tags', () => {
    const started = performance.now()
    expect(toSourceLines('một dòng nhật ký\n'.repeat(100_000), 'markup')).toHaveLength(100_000)
    expect(toSourceLines('<td>1</td>'.repeat(50_000), 'markup')).toHaveLength(50_000)
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})
