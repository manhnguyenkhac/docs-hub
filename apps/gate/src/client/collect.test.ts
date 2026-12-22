import { describe, expect, it } from 'vitest'
import { SYNC_META_DB } from '../sync-protocol'
import { createEncodeContext } from './codec'
import { localStorageFingerprint, readIndexedDB, readLocalStorage } from './collect'
import { createExcludeMatcher } from './exclude'

class FakeStorage implements Storage {
  private data = new Map<string, string>();
  [name: string]: unknown
  get length() {
    return this.data.size
  }
  key(index: number) {
    return Array.from(this.data.keys())[index] ?? null
  }
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value))
  }
  removeItem(key: string) {
    this.data.delete(key)
  }
  clear() {
    this.data.clear()
  }
}

describe('collect', () => {
  it('readLocalStorage returns every key sorted', () => {
    const storage = new FakeStorage()
    storage.setItem('b', '2')
    storage.setItem('a', '1')
    storage.setItem('ă', 'á')
    expect(readLocalStorage(storage)).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['ă', 'á'],
    ])
  })

  it('localStorageFingerprint changes when one value changes and is stable otherwise', () => {
    const storage = new FakeStorage()
    storage.setItem('x', '1')
    storage.setItem('y', '2')
    const first = localStorageFingerprint(storage)
    expect(localStorageFingerprint(storage)).toBe(first)
    storage.setItem('y', '3')
    expect(localStorageFingerprint(storage)).not.toBe(first)
  })

  it('readLocalStorage and the fingerprint leave out excluded keys (auth SDK defaults and page patterns)', () => {
    const storage = new FakeStorage()
    storage.setItem('note', 'x')
    storage.setItem('sb-project-auth-token', '{"access_token":"t"}')
    storage.setItem('secret:key', 'k')
    const exclude = createExcludeMatcher({ localStorage: ['secret:*'], indexedDB: [] })
    expect(readLocalStorage(storage, exclude)).toEqual([['note', 'x']])
    expect(readLocalStorage(storage)).toEqual([
      ['note', 'x'],
      ['secret:key', 'k'],
    ])
    const before = localStorageFingerprint(storage, exclude)
    storage.setItem('sb-project-auth-token', '{"access_token":"refreshed"}')
    storage.setItem('secret:key', 'k2')
    expect(localStorageFingerprint(storage, exclude)).toBe(before)
  })

  it('readIndexedDB never opens excluded databases', async () => {
    const opened: string[] = []
    const factory = {
      databases: async () =>
        ['app', 'firebaseLocalStorageDb', SYNC_META_DB, 'cache-v1', 'other'].map((name) => ({ name, version: 1 })),
      open(name: string) {
        opened.push(name)
        // As a browser answers for a database that was deleted after databases() listed it.
        const request: Partial<IDBOpenDBRequest> = {}
        queueMicrotask(() => {
          request.onupgradeneeded?.call(
            request as IDBOpenDBRequest,
            new Event('upgradeneeded') as IDBVersionChangeEvent,
          )
          request.onerror?.call(request as IDBOpenDBRequest, new Event('error'))
        })
        return request
      },
    } as unknown as IDBFactory
    const exclude = createExcludeMatcher({ localStorage: [], indexedDB: ['cache-*'] })
    expect(await readIndexedDB(factory, createEncodeContext(Number.POSITIVE_INFINITY), exclude)).toEqual([])
    expect(opened).toEqual(['app', 'other'])
  })

  it('readIndexedDB fails when a database cannot be opened, instead of leaving it out', async () => {
    const factory = {
      databases: async () => [{ name: 'app', version: 1 }],
      open() {
        const request = { error: new Error('UnknownError') } as unknown as IDBOpenDBRequest
        queueMicrotask(() => request.onerror?.call(request, new Event('error')))
        return request
      },
    } as unknown as IDBFactory
    await expect(readIndexedDB(factory, createEncodeContext(1_000))).rejects.toThrow('UnknownError')
  })
})
