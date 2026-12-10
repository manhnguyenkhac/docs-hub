import { describe, expect, it } from 'vitest'
import type { SnapshotPayload } from '../sync-protocol'
import { PayloadTooLargeError } from './codec'
import { preparePayload, serializePayload, sha256Hex, splitUtf8 } from './payload'

const sample: SnapshotPayload = {
  v: 1,
  localStorage: [
    ['ghi-chu', 'Xin chào, đồng bộ! 🎉'],
    ['so', '42'],
  ],
  indexedDB: [{ name: 'mau', version: 1, stores: [] }],
}

const fatal = new TextDecoder('utf-8', { fatal: true })

describe('payload', () => {
  it('serializePayload is deterministic for the same input', () => {
    expect(serializePayload(sample)).toEqual(serializePayload(structuredClone(sample)))
  })

  it('sha256Hex(abc) is the known digest', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('splitUtf8 never cuts a 3-byte Vietnamese character or a 4-byte emoji, for maxBytes 4–7', () => {
    const bytes = new TextEncoder().encode('aờ🎉bế🙂ữc'.repeat(5))
    for (let max = 4; max <= 7; max++) {
      const chunks = splitUtf8(bytes, max)
      let joined = ''
      let total = 0
      for (const chunk of chunks) {
        expect(chunk.byteLength).toBeLessThanOrEqual(max)
        expect(chunk.byteLength).toBeGreaterThan(0)
        joined += fatal.decode(chunk)
        total += chunk.byteLength
      }
      expect(total).toBe(bytes.byteLength)
      expect(joined).toBe('aờ🎉bế🙂ữc'.repeat(5))
    }
  })

  it('splitUtf8 returns one chunk when the input fits and rejects maxBytes below 4', () => {
    const bytes = new TextEncoder().encode('ngắn')
    expect(splitUtf8(bytes, 100)).toEqual([bytes])
    expect(() => splitUtf8(bytes, 3)).toThrow(RangeError)
  })

  it('preparePayload reports the UTF-8 size, matching checksums and the expected chunk count', async () => {
    const bytes = serializePayload(sample)
    const snap = await preparePayload(sample, 7, 1234, { maxBytes: 10_000, chunkBytes: 16 })
    expect(snap.gen).toBe(7)
    expect(snap.createdAt).toBe(1234)
    expect(snap.size).toBe(bytes.byteLength)
    expect(snap.checksum).toBe(await sha256Hex(bytes))
    expect(snap.chunks.length).toBeGreaterThanOrEqual(Math.ceil(bytes.byteLength / 16))
    expect(snap.chunks.reduce((n, c) => n + c.byteLength, 0)).toBe(bytes.byteLength)
    expect(snap.chunkChecksums).toEqual(await Promise.all(snap.chunks.map((c) => sha256Hex(c))))
    const one = await preparePayload(sample, 1, 0)
    expect(one.chunks).toHaveLength(1)
    expect(one.chunkChecksums).toEqual([one.checksum])
  })

  it('preparePayload throws PayloadTooLargeError above maxBytes', async () => {
    await expect(preparePayload(sample, 1, 0, { maxBytes: 10, chunkBytes: 4 })).rejects.toBeInstanceOf(
      PayloadTooLargeError,
    )
  })
})
