import { describe, expect, it } from 'vitest'
import { cleanPastedHtml, detectTitle, looksLikeHtml, TITLE_SEARCH_CHARS } from './html-text'

describe('detectTitle', () => {
  it('reads the title as text', () => {
    expect(detectTitle('<!doctype html><head><title>\n  Cài đặt   máy chủ\n</title></head>')).toBe('Cài đặt máy chủ')
    expect(detectTitle('<TITLE lang="vi">A &amp; B &lt;1&gt; &#272;&#x1EA1;i &la;</TITLE >')).toBe('A & B <1> Đại &la;')
  })

  it('ignores titles in comments and in inline SVG', () => {
    expect(detectTitle('<!-- <title>Cũ</title> --><title>Mới</title>')).toBe('Mới')
    expect(detectTitle('<!-- <title>Cũ</title> --!><title>Mới</title>')).toBe('Mới')
    // A comment that is never closed runs to the end of the file.
    expect(detectTitle('<!-- <title>Cũ</title>')).toBe('')
    expect(detectTitle('<!-- <body> --><title>Mới</title>')).toBe('Mới')
    // Inside a title, the same characters are text.
    expect(detectTitle('<title>A <!-- b --> c</title>')).toBe('A <!-- b --> c')
    expect(detectTitle('<html><body><svg><title>Biểu tượng</title></svg>')).toBe('')
    expect(detectTitle('<svg viewBox="0 0 1 1"><title>Biểu tượng</title></svg>')).toBe('')
  })

  it('gives nothing without a title, and looks at the start of the file only', () => {
    expect(detectTitle('<h1>Trang</h1>')).toBe('')
    expect(detectTitle(`${' '.repeat(TITLE_SEARCH_CHARS)}<title>Xa</title>`)).toBe('')
    expect(detectTitle(`<title>${'x'.repeat(500)}</title>`)).toHaveLength(200)
    expect(detectTitle('<title>&#0;&#9999999;</title>')).toBe('&#0;&#9999999;')
  })
})

describe('cleanPastedHtml', () => {
  it('keeps plain HTML byte for byte', () => {
    const html = '  <p>```html không phải khối mã```</p>\n'
    expect(cleanPastedHtml(html)).toEqual({ html, trimmed: false })
  })

  it('takes the code block out of a copied chat answer', () => {
    const answer = 'Đây là trang:\n\n```html\n<!doctype html>\n<p>1</p>\n```\n\nBạn cần gì thêm?'
    expect(cleanPastedHtml(answer)).toEqual({ html: '<!doctype html>\n<p>1</p>', trimmed: true })
    expect(cleanPastedHtml('```\r\n<p>2</p>\r\n```').html).toBe('<p>2</p>')
    // Cut off before the closing fence.
    expect(cleanPastedHtml('```html\n<p>3</p>').html).toBe('<p>3</p>')
  })

  it('leaves text without an HTML block alone', () => {
    const markdown = '# Tiêu đề\n```js\nlet a\n```'
    expect(cleanPastedHtml(markdown)).toEqual({ html: markdown, trimmed: false })
  })
})

it('tells HTML from plain text', () => {
  expect(looksLikeHtml('<!DOCTYPE html><html>')).toBe(true)
  expect(looksLikeHtml('<div class="a">')).toBe(true)
  expect(looksLikeHtml('# Tiêu đề\n- a < b > c')).toBe(false)
})
