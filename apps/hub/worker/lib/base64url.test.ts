import { describe, expect, it } from 'vitest'
import { base64Decode, base64Encode, base64UrlDecode, base64UrlEncode } from './base64url.ts'

describe('base64url', () => {
  it('encodes with the URL-safe alphabet and no padding', () => {
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff]))).toBe('-_8')
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xef, 0xbe]))).toBe('----')
    expect(base64UrlEncode(new Uint8Array([]))).toBe('')
  })

  it('round-trips byte arrays of length 0 to 64', () => {
    for (let length = 0; length <= 64; length++) {
      const bytes = new Uint8Array(length)
      for (let i = 0; i < length; i++) bytes[i] = (i * 37 + length) % 256
      const encoded = base64UrlEncode(bytes)
      expect(encoded).not.toMatch(/[+/=]/)
      expect(base64UrlDecode(encoded)).toEqual(bytes)
    }
  })

  it('rejects +, /, = and invalid lengths on decode', () => {
    expect(() => base64UrlDecode('ab+c')).toThrow(TypeError)
    expect(() => base64UrlDecode('ab/c')).toThrow(TypeError)
    expect(() => base64UrlDecode('ab==')).toThrow(TypeError)
    expect(() => base64UrlDecode('abcde')).toThrow(TypeError)
    expect(() => base64UrlDecode('ab c')).toThrow(TypeError)
  })

  it('round-trips standard base64 with padding', () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0x00, 0x10])
    expect(base64Encode(bytes)).toBe('+/8AEA==')
    expect(base64Decode('+/8AEA==')).toEqual(bytes)
  })
})
