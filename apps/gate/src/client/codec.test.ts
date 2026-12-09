import { describe, expect, it } from 'vitest'
import {
  base64ToBytes,
  bytesToBase64,
  createEncodeContext,
  decodeValue,
  encodeValue,
  encodeValueAsync,
  jsonStringBytes,
  PayloadTooLargeError,
  SyncCodecError,
} from './codec'

async function roundTrip(value: unknown): Promise<unknown> {
  // Through JSON, as the snapshot travels.
  return decodeValue(JSON.parse(JSON.stringify(await encodeValueAsync(value))))
}

describe('codec', () => {
  it('leaves JSON-safe values unchanged', async () => {
    const value = { a: 1, b: 'chữ', c: [true, false, null, { d: 2.5 }], e: {} }
    expect(await encodeValueAsync(value)).toEqual(value)
    expect(await roundTrip(value)).toEqual(value)
  })

  it('Date round-trips to a Date with the same epoch ms', async () => {
    const date = new Date(Date.UTC(2026, 11, 7, 1, 2, 3, 456))
    const out = await roundTrip(date)
    expect(out).toBeInstanceOf(Date)
    expect((out as Date).getTime()).toBe(date.getTime())
  })

  it('an invalid Date round-trips to an invalid Date', async () => {
    const out = await roundTrip(new Date(Number.NaN))
    expect(out).toBeInstanceOf(Date)
    expect(Number.isNaN((out as Date).getTime())).toBe(true)
  })

  it('Blob keeps its type and bytes', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const out = await roundTrip(new Blob([bytes], { type: 'image/png' }))
    expect(out).toBeInstanceOf(Blob)
    expect((out as Blob).type).toBe('image/png')
    expect(new Uint8Array(await (out as Blob).arrayBuffer())).toEqual(bytes)
  })

  it('File keeps name, type and lastModified', async () => {
    const file = new File(['nội dung'], 'ghi-chu.txt', { type: 'text/plain', lastModified: 1_700_000_000_123 })
    const out = (await roundTrip(file)) as File
    expect(out).toBeInstanceOf(File)
    expect(out.name).toBe('ghi-chu.txt')
    expect(out.type).toBe('text/plain')
    expect(out.lastModified).toBe(1_700_000_000_123)
    expect(await out.text()).toBe('nội dung')
  })

  it('ArrayBuffer, DataView and each typed array keep class and values', async () => {
    const values = [
      new Uint8Array([0, 1, 255]),
      new Int16Array([-32768, 0, 32767]),
      new Float32Array([1.5, -2.25]),
      new Float64Array([Math.PI, -0]),
      new BigInt64Array([-(2n ** 63n), 2n ** 63n - 1n]),
      new Uint8ClampedArray([0, 128, 255]),
    ]
    for (const value of values) {
      const out = await roundTrip(value)
      expect(out?.constructor).toBe(value.constructor)
      expect(Array.from(out as Iterable<unknown>)).toEqual(Array.from(value as Iterable<unknown>))
    }
    const buffer = new Uint8Array([9, 8, 7]).buffer
    const outBuffer = await roundTrip(buffer)
    expect(outBuffer).toBeInstanceOf(ArrayBuffer)
    expect(new Uint8Array(outBuffer as ArrayBuffer)).toEqual(new Uint8Array([9, 8, 7]))
    const view = new DataView(new Uint8Array([1, 2, 3, 4]).buffer, 1, 2)
    const outView = (await roundTrip(view)) as DataView
    expect(outView).toBeInstanceOf(DataView)
    expect([outView.getUint8(0), outView.getUint8(1), outView.byteLength]).toEqual([2, 3, 2])
  })

  it('a subarray view encodes only its own bytes', async () => {
    const whole = new Uint8Array([1, 2, 3, 4, 5, 6])
    const encoded = (await encodeValueAsync(whole.subarray(2, 4))) as { b64: string }
    expect(base64ToBytes(encoded.b64)).toEqual(new Uint8Array([3, 4]))
  })

  it('Map with non-string keys, Set, RegExp, bigint, undefined, NaN, ±Infinity and -0 round-trip', async () => {
    const value = {
      map: new Map<unknown, unknown>([
        [1, 'một'],
        [new Date(0), 'ngày'],
        [null, [1, 2]],
      ]),
      set: new Set(['a', 2, null]),
      re: /xin\s+chào/giu,
      big: 12345678901234567890n,
      nothing: undefined,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      ninf: Number.NEGATIVE_INFINITY,
      nzero: -0,
    }
    const out = (await roundTrip(value)) as typeof value
    expect(out.map).toBeInstanceOf(Map)
    const entries = Array.from(out.map)
    expect(entries[0]).toEqual([1, 'một'])
    expect(entries[1]?.[0]).toBeInstanceOf(Date)
    expect(entries[2]).toEqual([null, [1, 2]])
    expect(out.set).toEqual(new Set(['a', 2, null]))
    expect(out.re).toBeInstanceOf(RegExp)
    expect([out.re.source, out.re.flags]).toEqual([value.re.source, value.re.flags])
    expect(out.big).toBe(12345678901234567890n)
    expect('nothing' in out).toBe(true)
    expect(out.nothing).toBeUndefined()
    expect(out.nan).toBeNaN()
    expect(out.inf).toBe(Number.POSITIVE_INFINITY)
    expect(out.ninf).toBe(Number.NEGATIVE_INFINITY)
    expect(Object.is(out.nzero, -0)).toBe(true)
  })

  it('nested Map of arrays of Blobs round-trips', async () => {
    const value = new Map([['ảnh', [new Blob(['a'], { type: 'text/plain' }), new Blob([new Uint8Array([1, 2])])]]])
    const out = (await roundTrip(value)) as Map<string, Blob[]>
    const blobs = out.get('ảnh') ?? []
    expect(blobs).toHaveLength(2)
    expect(await blobs[0]?.text()).toBe('a')
    expect(new Uint8Array(await (blobs[1] as Blob).arrayBuffer())).toEqual(new Uint8Array([1, 2]))
  })

  it('an object with its own $t key is escaped and round-trips', async () => {
    const value = { $t: 'Date', v: 5 }
    const encoded = await encodeValueAsync(value)
    expect(encoded).toEqual({ $t: 'Object', v: { $t: 'Date', v: 5 } })
    expect(await roundTrip(value)).toEqual(value)
  })

  it('an own __proto__ key stays an own property and leaves the prototype alone', () => {
    const out = decodeValue(JSON.parse('{"__proto__": {"polluted": true}, "a": 1}')) as Record<string, unknown>
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.hasOwn(out, '__proto__')).toBe(true)
    expect((out as { polluted?: boolean }).polluted).toBeUndefined()
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('a cyclic value throws SyncCodecError, a shared reference does not', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(() => encodeValue(cyclic, createEncodeContext(Number.POSITIVE_INFINITY))).toThrow(SyncCodecError)
    const shared = { x: 1 }
    expect(encodeValue([shared, shared], createEncodeContext(Number.POSITIVE_INFINITY))).toEqual([{ x: 1 }, { x: 1 }])
  })

  it('function, symbol, WeakMap and Error throw SyncCodecError naming the type', () => {
    const cases: [unknown, string][] = [
      [() => 1, 'function'],
      [Symbol('s'), 'symbol'],
      [new WeakMap(), 'WeakMap'],
      [new Error('x'), 'Error'],
    ]
    for (const [value, name] of cases) {
      expect(() => encodeValue(value, createEncodeContext(Number.POSITIVE_INFINITY))).toThrow(
        new RegExp(`type ${name}`),
      )
      expect(() => encodeValue(value, createEncodeContext(Number.POSITIVE_INFINITY))).toThrow(SyncCodecError)
    }
  })

  it('decodeValue rejects unknown tags, a Date with a string v and invalid base64', () => {
    expect(() => decodeValue({ $t: 'Nope' })).toThrow(SyncCodecError)
    expect(() => decodeValue({ $t: 'Date', v: '2026-01-01' })).toThrow(SyncCodecError)
    expect(() => decodeValue({ $t: 'Uint8Array', b64: 'not base64!' })).toThrow(SyncCodecError)
    expect(() => decodeValue({ $t: 'Int16Array', b64: 'AAAA' })).toThrow(SyncCodecError)
    expect(() => decodeValue({ $t: 'bigint', v: '1.5' })).toThrow(SyncCodecError)
  })

  it('base64 helpers round-trip all 256 byte values, lengths 0–3 and 1 MiB', () => {
    const all = new Uint8Array(256).map((_, i) => i)
    expect(base64ToBytes(bytesToBase64(all))).toEqual(all)
    for (const length of [0, 1, 2, 3]) {
      const bytes = all.subarray(250, 250 + length)
      expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes)
    }
    const big = new Uint8Array(1024 * 1024).map((_, i) => (i * 31) & 0xff)
    const b64 = bytesToBase64(big)
    expect(b64).not.toMatch(/=[^=]/)
    expect(base64ToBytes(b64)).toEqual(big)
  })

  it('encoding stops with PayloadTooLargeError when the estimate exceeds maxSize, without reading the Blob', () => {
    let read = false
    const blob = new Blob([new Uint8Array(10_000)])
    blob.arrayBuffer = () => {
      read = true
      return Promise.resolve(new ArrayBuffer(0))
    }
    expect(() => encodeValue({ blob }, createEncodeContext(1_000))).toThrow(PayloadTooLargeError)
    expect(read).toBe(false)
  })

  it('jsonStringBytes is at least the UTF-8 length of the JSON-encoded string', () => {
    const samples = [
      '',
      'abc',
      'Tiếng Việt có dấu',
      '漢字かな',
      '😀 emoji',
      'quote " and \\ slash',
      'tab\tnew\nline\u0001',
    ]
    for (const sample of samples) {
      const exact = new TextEncoder().encode(JSON.stringify(sample)).byteLength
      expect(jsonStringBytes(sample)).toBeGreaterThanOrEqual(exact)
    }
    expect(jsonStringBytes('abc')).toBe(5)
    expect(jsonStringBytes('ệ'.repeat(1_000))).toBe(3_002)
  })

  it('non-ASCII strings hit the size limit while encoding, before serialization', () => {
    // 400 000 Vietnamese characters are 1.2 MB of UTF-8 but only 400 000 UTF-16 code units.
    expect(() => encodeValue({ note: 'ệ'.repeat(400_000) }, createEncodeContext(1_000_000))).toThrow(
      PayloadTooLargeError,
    )
    expect(() => encodeValue({ note: 'a'.repeat(400_000) }, createEncodeContext(1_000_000))).not.toThrow()
  })
})
