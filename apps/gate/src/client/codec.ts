// Tagged-JSON codec for snapshot payload v1 (docs/ARCHITECTURE.md §4.6).
// Keep it self-contained: only `import type`, no runtime imports and only erasable syntax, because the e2e test
// double serves this file to a browser through Node's stripTypeScriptTypes.
import type { EncodedValue } from '../sync-protocol'

export class SyncCodecError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SyncCodecError'
  }
}

export class PayloadTooLargeError extends Error {
  size: number
  constructor(size: number) {
    super(`snapshot is too large (${size} bytes)`)
    this.name = 'PayloadTooLargeError'
    this.size = size
  }
}

export interface EncodeContext {
  /** Blob reads started by encodeValue; their bytes land in the output when they settle. */
  pending: Promise<void>[]
  /** Running estimate of the encoded size in bytes. */
  size: number
  maxSize: number
}

type EncodedObject = { [key: string]: EncodedValue }

const BINARY_VIEWS = [
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'DataView',
]

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/
// A multiple of 3, so each slice encodes to base64 without padding in the middle.
const B64_SLICE = 0x6000

export function createEncodeContext(maxSize: number): EncodeContext {
  return { pending: [], size: 0, maxSize }
}

function tagOf(value: object): string {
  return Object.prototype.toString.call(value).slice(8, -1)
}

function grow(ctx: EncodeContext, bytes: number): void {
  ctx.size += bytes
  if (ctx.size > ctx.maxSize) throw new PayloadTooLargeError(ctx.size)
}

const PLAIN_ASCII = /^[\x20\x21\x23-\x5b\x5d-\x7e]*$/

/**
 * UTF-8 bytes of a string once JSON-encoded, quotes included (an upper bound: every escape counts 6 bytes), so the
 * 20 MB limit triggers before a large non-ASCII dataset is fully encoded and serialized.
 */
export function jsonStringBytes(value: string): number {
  if (PLAIN_ASCII.test(value)) return value.length + 2
  let bytes = 2
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x22 || code === 0x5c) bytes += 6
    else if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    // A surrogate half is half of a 4-byte pair (or a 6-byte escape when lone): 3 is close enough either way.
    else bytes += 3
  }
  return bytes
}

function encodeNumber(value: number): EncodedValue {
  if (Number.isNaN(value)) return { $t: 'number', v: 'NaN' }
  if (value === Number.POSITIVE_INFINITY) return { $t: 'number', v: 'Infinity' }
  if (value === Number.NEGATIVE_INFINITY) return { $t: 'number', v: '-Infinity' }
  if (Object.is(value, -0)) return { $t: 'number', v: '-0' }
  return value
}

function encodeBlob(blob: Blob, out: EncodedObject, ctx: EncodeContext): void {
  // Check the size before reading anything.
  grow(ctx, Math.ceil(blob.size / 3) * 4 + 64)
  ctx.pending.push(
    blob.arrayBuffer().then((buffer) => {
      out.b64 = bytesToBase64(new Uint8Array(buffer))
    }),
  )
}

/**
 * Encodes a structured-clonable value into JSON-safe form. Synchronous, so it can run inside an IndexedDB
 * transaction; Blob bytes are filled in once `ctx.pending` settles (see finishEncoding).
 */
export function encodeValue(value: unknown, ctx: EncodeContext): EncodedValue {
  return encodeInner(value, ctx, new Set())
}

function encodeInner(value: unknown, ctx: EncodeContext, ancestors: Set<object>): EncodedValue {
  switch (typeof value) {
    case 'string':
      grow(ctx, jsonStringBytes(value))
      return value
    case 'boolean':
      grow(ctx, 5)
      return value
    case 'number':
      grow(ctx, 24)
      return encodeNumber(value)
    case 'undefined':
      grow(ctx, 16)
      return { $t: 'undefined' }
    case 'bigint':
      grow(ctx, 24)
      return { $t: 'bigint', v: value.toString() }
    case 'object':
      break
    default:
      throw new SyncCodecError(`cannot encode a value of type ${typeof value}`)
  }
  if (value === null) {
    grow(ctx, 4)
    return null
  }
  if (ancestors.has(value)) throw new SyncCodecError('cannot encode a cyclic value')
  ancestors.add(value)
  try {
    return encodeObject(value, ctx, ancestors)
  } finally {
    ancestors.delete(value)
  }
}

function encodeObject(value: object, ctx: EncodeContext, ancestors: Set<object>): EncodedValue {
  grow(ctx, 8)
  if (Array.isArray(value)) {
    const out: EncodedValue[] = []
    for (let i = 0; i < value.length; i++) out.push(encodeInner(value[i], ctx, ancestors))
    return out
  }
  const tag = tagOf(value)
  switch (tag) {
    case 'Object': {
      const out: EncodedObject = {}
      for (const key of Object.keys(value)) {
        grow(ctx, jsonStringBytes(key) + 2)
        Object.defineProperty(out, key, {
          value: encodeInner((value as Record<string, unknown>)[key], ctx, ancestors),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      return Object.hasOwn(out, '$t') ? { $t: 'Object', v: out } : out
    }
    case 'Date': {
      const time = Date.prototype.getTime.call(value)
      return { $t: 'Date', v: Number.isNaN(time) ? null : time }
    }
    case 'RegExp': {
      const re = value as RegExp
      grow(ctx, re.source.length)
      return { $t: 'RegExp', source: re.source, flags: re.flags }
    }
    case 'Map': {
      const entries: EncodedValue[] = []
      for (const [k, v] of value as Map<unknown, unknown>) {
        entries.push([encodeInner(k, ctx, ancestors), encodeInner(v, ctx, ancestors)])
      }
      return { $t: 'Map', v: entries }
    }
    case 'Set': {
      const items: EncodedValue[] = []
      for (const item of value as Set<unknown>) items.push(encodeInner(item, ctx, ancestors))
      return { $t: 'Set', v: items }
    }
    case 'ArrayBuffer': {
      const bytes = new Uint8Array(value as ArrayBuffer)
      grow(ctx, Math.ceil(bytes.byteLength / 3) * 4)
      return { $t: 'ArrayBuffer', b64: bytesToBase64(bytes) }
    }
    case 'Blob': {
      const blob = value as Blob
      const out: EncodedObject = { $t: 'Blob', type: blob.type, b64: '' }
      encodeBlob(blob, out, ctx)
      return out
    }
    case 'File': {
      const file = value as File
      const out: EncodedObject = {
        $t: 'File',
        name: file.name,
        type: file.type,
        lastModified: file.lastModified,
        b64: '',
      }
      encodeBlob(file, out, ctx)
      return out
    }
  }
  if (BINARY_VIEWS.includes(tag) && ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    grow(ctx, Math.ceil(bytes.byteLength / 3) * 4)
    return { $t: tag, b64: bytesToBase64(bytes) }
  }
  throw new SyncCodecError(`cannot encode a value of type ${tag}`)
}

/** Waits for every Blob read started by encodeValue (and any started while waiting). */
export async function finishEncoding(ctx: EncodeContext): Promise<void> {
  while (ctx.pending.length > 0) {
    const batch = ctx.pending.splice(0)
    await Promise.all(batch)
  }
}

export async function encodeValueAsync(value: unknown, maxSize = Number.POSITIVE_INFINITY): Promise<EncodedValue> {
  const ctx = createEncodeContext(maxSize)
  const encoded = encodeValue(value, ctx)
  await finishEncoding(ctx)
  return encoded
}

function fail(message: string): never {
  throw new SyncCodecError(message)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field(obj: Record<string, unknown>, key: string, type: 'string' | 'number'): string | number {
  const value = obj[key]
  if (typeof value !== type) fail(`${String(obj.$t)}: field ${key} must be a ${type}`)
  return value as string | number
}

function decodeBinary(tag: string, b64: unknown): unknown {
  if (typeof b64 !== 'string') fail(`${tag}: field b64 must be a string`)
  const bytes = base64ToBytes(b64)
  if (tag === 'ArrayBuffer') return bytes.buffer
  if (tag === 'DataView') return new DataView(bytes.buffer)
  const Ctor = (globalThis as unknown as Record<string, unknown>)[tag] as
    | (new (
        buffer: ArrayBuffer,
      ) => ArrayBufferView)
    | undefined
  if (typeof Ctor !== 'function') fail(`${tag} is not available in this browser`)
  const unit = (Ctor as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT
  if (bytes.byteLength % unit !== 0) fail(`${tag}: byte length ${bytes.byteLength} is not a multiple of ${unit}`)
  return new Ctor(bytes.buffer)
}

function decodeTagged(obj: Record<string, unknown>): unknown {
  const tag = obj.$t
  switch (tag) {
    case 'undefined':
      return undefined
    case 'number': {
      const special = obj.v
      if (special === 'NaN') return Number.NaN
      if (special === 'Infinity') return Number.POSITIVE_INFINITY
      if (special === '-Infinity') return Number.NEGATIVE_INFINITY
      if (special === '-0') return -0
      return fail('number: unknown special value')
    }
    case 'bigint': {
      const text = field(obj, 'v', 'string') as string
      if (!/^-?\d+$/.test(text)) fail('bigint: not an integer')
      return BigInt(text)
    }
    case 'Date': {
      if (obj.v === null) return new Date(Number.NaN)
      return new Date(field(obj, 'v', 'number') as number)
    }
    case 'RegExp':
      try {
        return new RegExp(field(obj, 'source', 'string') as string, field(obj, 'flags', 'string') as string)
      } catch (error) {
        if (error instanceof SyncCodecError) throw error
        return fail('RegExp: invalid source or flags')
      }
    case 'Object': {
      if (!isRecord(obj.v)) fail('Object: field v must be an object')
      return decodePlainObject(obj.v)
    }
    case 'Map': {
      if (!Array.isArray(obj.v)) fail('Map: field v must be an array')
      const map = new Map<unknown, unknown>()
      for (const entry of obj.v) {
        if (!Array.isArray(entry) || entry.length !== 2) fail('Map: each entry must be a [key, value] pair')
        map.set(decodeValue(entry[0]), decodeValue(entry[1]))
      }
      return map
    }
    case 'Set': {
      if (!Array.isArray(obj.v)) fail('Set: field v must be an array')
      return new Set(obj.v.map((item) => decodeValue(item)))
    }
    case 'Blob':
      return new Blob([base64ToBytes(field(obj, 'b64', 'string') as string)], {
        type: field(obj, 'type', 'string') as string,
      })
    case 'File':
      return new File([base64ToBytes(field(obj, 'b64', 'string') as string)], field(obj, 'name', 'string') as string, {
        type: field(obj, 'type', 'string') as string,
        lastModified: field(obj, 'lastModified', 'number') as number,
      })
  }
  if (typeof tag === 'string' && (tag === 'ArrayBuffer' || BINARY_VIEWS.includes(tag)))
    return decodeBinary(tag, obj.b64)
  return fail(`unknown tag ${JSON.stringify(tag)}`)
}

function decodePlainObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(obj)) {
    // defineProperty keeps '__proto__' an own key instead of changing the prototype.
    Object.defineProperty(out, key, {
      value: decodeValue(obj[key]),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/** Strict inverse of encodeValue: an unknown tag or a malformed field throws SyncCodecError. */
export function decodeValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('a plain number must be finite')
    return value
  }
  if (Array.isArray(value)) return value.map((item) => decodeValue(item))
  if (isRecord(value)) {
    if (Object.hasOwn(value, '$t')) return decodeTagged(value)
    return decodePlainObject(value)
  }
  return fail(`cannot decode a value of type ${typeof value}`)
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i += B64_SLICE) {
    const slice = bytes.subarray(i, i + B64_SLICE)
    out += btoa(String.fromCharCode.apply(null, slice as unknown as number[]))
  }
  return out
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (b64.length % 4 !== 0 || !B64_RE.test(b64)) fail('invalid base64')
  let binary: string
  try {
    binary = atob(b64)
  } catch {
    return fail('invalid base64')
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
