import { describe, expect, it } from 'vitest'
import type { SnapshotPayload } from '../sync-protocol'
import { PayloadTooLargeError } from './codec'
import { joinChunks, NOTHING, parsePayload, preparePayload, serializePayload, sha256Hex, splitUtf8 } from './payload'

const sample: SnapshotPayload = {
  v: 1,
  localStorage: [
    ['ghi-chu', 'Xin chào, đồng bộ! 🎉'],
    ['so', '42'],
  ],
  indexedDB: [{ name: 'mau', version: 1, stores: [] }],
}

const fatal = new TextDecoder('utf-8', { fatal: true })

describe('parsePayload', () => {
  const store = {
    name: 'anh',
    keyPath: 'id',
    autoIncrement: false,
    indexes: [{ name: 'theo-ngay', keyPath: ['nam', 'thang'], unique: false, multiEntry: false }],
    records: [[{ $t: 'Date', v: 5 }, { luc: { $t: 'Date', v: 5 } }]],
  }
  const full = { ...sample, indexedDB: [{ name: 'mau', version: 2, stores: [store] }] }
  const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  const withStore = (change: object) => ({
    ...full,
    indexedDB: [{ ...full.indexedDB[0], stores: [{ ...store, ...change }] }],
  })

  it('gives back what was serialized, from the joined chunks', () => {
    const chunks = splitUtf8(bytesOf(full), 7)
    expect(chunks.length).toBeGreaterThan(5)
    expect(parsePayload(joinChunks(chunks))).toEqual(full)
  })

  it('rejects anything that could not be written back completely', () => {
    for (const bad of [
      null,
      { ...full, v: 2 },
      { ...full, localStorage: {} },
      { ...full, localStorage: [['a', 1]] },
      { ...full, localStorage: [['a']] },
      { ...full, indexedDB: undefined },
      { ...full, indexedDB: [{ ...full.indexedDB[0], version: 0 }] },
      { ...full, indexedDB: [{ ...full.indexedDB[0], stores: null }] },
      withStore({ name: 1 }),
      withStore({ keyPath: 5 }),
      withStore({ autoIncrement: undefined }),
      withStore({ indexes: [{ name: 'x', keyPath: null, unique: false, multiEntry: false }] }),
      withStore({ records: [['only-a-key']] }),
      withStore({ records: [['k', { $t: 'KieuLa' }]] }),
      withStore({ records: [['k', { $t: 'Blob', type: 'image/png' }]] }),
    ]) {
      expect(() => parsePayload(bytesOf(bad)), JSON.stringify(bad)).toThrow()
    }
    expect(() => parsePayload(bytesOf(full).subarray(1))).toThrow()
    expect(() => parsePayload(new Uint8Array([0x22, 0xff, 0x22]))).toThrow()
  })
})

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

  it('a snapshot without a key or record is empty, whatever databases the app has opened', async () => {
    const withRecords = (records: [number, number][]): SnapshotPayload => ({
      ...NOTHING,
      indexedDB: [
        { name: 'app', version: 1, stores: [{ name: 's', keyPath: null, autoIncrement: false, indexes: [], records }] },
      ],
    })
    const opened = withRecords([])
    expect((await preparePayload(NOTHING, 0, 0)).empty).toBe(true)
    expect((await preparePayload(opened, 0, 0)).empty).toBe(true)
    expect((await preparePayload({ ...opened, localStorage: [['a', '']] }, 0, 0)).empty).toBe(false)
    expect((await preparePayload(withRecords([[1, 2]]), 0, 0)).empty).toBe(false)
  })
})
