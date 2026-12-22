import { describe, expect, it } from 'vitest'
import { plain, safeJson } from './format.ts'

describe('plain', () => {
  it.each([
    ['a colour code', 'a\u001b[31mb', 'a [31mb'],
    ['a C1 control', 'a\u009bb', 'a b'],
    ['line breaks, the Unicode ones too', 'a\r\nb\u2028c\u2029d', 'a b c d'],
    ['a change of direction', 'a\u202eb\u2066c', 'abc'],
    ['invisible tag characters', 'a\u{e0041}\u{e007f}b', 'ab'],
    ['zero-width spaces', 'a\u200bb\u2060c\ufeffd', 'abcd'],
  ])('takes out %s', (_name, text, expected) => {
    expect(plain(text)).toBe(expected)
  })

  it('keeps Vietnamese text, emoji and the joiners of other scripts', () => {
    expect(plain('Cài đặt máy chủ 👩\u200d💻 می\u200cخواهم')).toBe('Cài đặt máy chủ 👩\u200d💻 می\u200cخواهم')
  })
})

describe('safeJson', () => {
  it('escapes what could change how the JSON looks, without changing its value', () => {
    const value = { name: 'a\u007f\u009b\u2028\u2029\u202e\u200b\ufeff\u{e0041}é 👩\u200d💻' }
    const json = safeJson(value)
    expect(json).toBe('{"name":"a\\u007f\\u009b\\u2028\\u2029\\u202e\\u200b\\ufeff\\udb40\\udc41é 👩\u200d💻"}')
    expect(JSON.parse(json)).toEqual(value)
  })
})
