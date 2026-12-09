import { describe, expect, it } from 'vitest'
import { localStorageFingerprint, readLocalStorage } from './collect'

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
})
