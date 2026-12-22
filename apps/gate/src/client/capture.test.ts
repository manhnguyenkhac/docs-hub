import { describe, expect, it, vi } from 'vitest'
import { SYNC_META_DB } from '../sync-protocol'
import { type CaptureTargets, installCapture } from './capture'

// Minimal stand-ins for the browser prototypes; each method logs the call so ordering can be checked.
function makeTargets(log: string[]) {
  class FakeStorage {
    setItem(key: string, value: string) {
      log.push(`setItem:${key}`)
      if (key === 'boom') throw new Error('QuotaExceededError')
      return value === 'ret' ? 'returned' : undefined
    }
    removeItem(key: string) {
      log.push(`removeItem:${key}`)
    }
    clear() {
      log.push('clear')
    }
  }
  class FakeObjectStore {
    transaction: { db: { name: string } }
    constructor(dbName: string) {
      this.transaction = { db: { name: dbName } }
    }
    put() {
      log.push('put')
      return 'request'
    }
    add() {
      log.push('add')
    }
    delete() {
      log.push('delete')
    }
    clear() {
      log.push('store.clear')
    }
    createIndex() {
      log.push('createIndex')
    }
    deleteIndex() {
      log.push('deleteIndex')
    }
    count() {
      log.push('count')
      return 'harmless request'
    }
  }
  class FakeCursor {
    source: unknown
    constructor(source: unknown) {
      this.source = source
    }
    update() {
      log.push('cursor.update')
    }
    delete() {
      log.push('cursor.delete')
    }
  }
  class FakeFactory {
    deleteDatabase(name: string) {
      log.push(`deleteDatabase:${name}`)
    }
  }
  class FakeDatabase {
    name: string
    constructor(name: string) {
      this.name = name
    }
    createObjectStore() {
      log.push('createObjectStore')
    }
    deleteObjectStore() {
      log.push('deleteObjectStore')
    }
  }
  const localStorage = new FakeStorage()
  const sessionStorage = new FakeStorage()
  const targets = {
    storageProto: FakeStorage.prototype,
    localStorage,
    objectStoreProto: FakeObjectStore.prototype,
    cursorProto: FakeCursor.prototype,
    factoryProto: FakeFactory.prototype,
    databaseProto: FakeDatabase.prototype,
  } as unknown as CaptureTargets
  return { targets, localStorage, sessionStorage, FakeObjectStore, FakeCursor, FakeFactory, FakeDatabase }
}

describe('installCapture', () => {
  it('setItem, removeItem and clear on localStorage call onChange once, after the original', () => {
    const log: string[] = []
    const { targets, localStorage } = makeTargets(log)
    const uninstall = installCapture(targets, () => log.push('change'))
    localStorage.setItem('a', '1')
    localStorage.removeItem('a')
    localStorage.clear()
    expect(log).toEqual(['setItem:a', 'change', 'removeItem:a', 'change', 'clear', 'change'])
    uninstall()
  })

  it('the same methods on another Storage (sessionStorage) do not call onChange', () => {
    const log: string[] = []
    const { targets, sessionStorage } = makeTargets(log)
    const onChange = vi.fn()
    const uninstall = installCapture(targets, onChange)
    sessionStorage.setItem('a', '1')
    sessionStorage.clear()
    expect(onChange).not.toHaveBeenCalled()
    uninstall()
  })

  it('return values and thrown errors pass through unchanged; a throwing original records nothing', () => {
    const log: string[] = []
    const { targets, localStorage } = makeTargets(log)
    const onChange = vi.fn()
    const uninstall = installCapture(targets, onChange)
    expect(localStorage.setItem('k', 'ret')).toBe('returned')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(() => localStorage.setItem('boom', 'x')).toThrow('QuotaExceededError')
    expect(onChange).toHaveBeenCalledTimes(1)
    uninstall()
  })

  it('an onChange that throws does not break the app call', () => {
    const log: string[] = []
    const { targets, localStorage } = makeTargets(log)
    const uninstall = installCapture(targets, () => {
      throw new Error('listener bug')
    })
    expect(() => localStorage.setItem('a', '1')).not.toThrow()
    uninstall()
  })

  it('IndexedDB writes, schema changes and deleteDatabase call onChange', () => {
    const log: string[] = []
    const { targets, FakeObjectStore, FakeCursor, FakeFactory, FakeDatabase } = makeTargets(log)
    const onChange = vi.fn()
    const uninstall = installCapture(targets, onChange)
    const store = new FakeObjectStore('app-db')
    expect(store.put()).toBe('request')
    store.add()
    store.delete()
    store.clear()
    store.createIndex()
    store.deleteIndex()
    const cursorOnStore = new FakeCursor(store)
    cursorOnStore.update()
    const cursorOnIndex = new FakeCursor({ objectStore: store })
    cursorOnIndex.delete()
    const db = new FakeDatabase('app-db')
    db.createObjectStore()
    db.deleteObjectStore()
    new FakeFactory().deleteDatabase('app-db')
    expect(onChange).toHaveBeenCalledTimes(11)
    uninstall()
  })

  it('writes to the __docs_hub_sync meta DB are ignored', () => {
    const log: string[] = []
    const { targets, FakeObjectStore, FakeCursor, FakeFactory, FakeDatabase } = makeTargets(log)
    const onChange = vi.fn()
    const uninstall = installCapture(targets, onChange)
    const store = new FakeObjectStore(SYNC_META_DB)
    store.put()
    store.clear()
    new FakeCursor(store).update()
    new FakeCursor({ objectStore: store }).delete()
    new FakeDatabase(SYNC_META_DB).createObjectStore()
    new FakeFactory().deleteDatabase(SYNC_META_DB)
    expect(onChange).not.toHaveBeenCalled()
    expect(log).toContain('put')
    uninstall()
  })

  it('installing twice does not double-wrap', () => {
    const log: string[] = []
    const { targets, localStorage } = makeTargets(log)
    const first = vi.fn()
    const second = vi.fn()
    const uninstallFirst = installCapture(targets, first)
    const uninstallSecond = installCapture(targets, second)
    localStorage.setItem('a', '1')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    uninstallSecond()
    uninstallFirst()
  })

  it('wrappers keep name and length; uninstall restores only methods that are still ours', () => {
    const log: string[] = []
    const { targets } = makeTargets(log)
    const proto = targets.storageProto as unknown as Record<string, (...args: unknown[]) => unknown>
    const originalSet = proto.setItem
    const originalRemove = proto.removeItem
    const uninstall = installCapture(targets, () => {})
    expect(proto.setItem).not.toBe(originalSet)
    expect(proto.setItem?.name).toBe('setItem')
    expect(proto.setItem?.length).toBe(2)
    expect(Object.getOwnPropertyDescriptor(proto, 'setItem')?.enumerable).toBe(false)
    // The app replaces removeItem after us: uninstall must leave its version alone.
    const appVersion = () => {}
    proto.removeItem = appVersion
    uninstall()
    expect(proto.setItem).toBe(originalSet)
    expect(proto.removeItem).toBe(appVersion)
    expect(proto.removeItem).not.toBe(originalRemove)
  })

  it('while the page is being replaced the app’s writes change nothing, and look as if they had worked', () => {
    const log: string[] = []
    const { targets, localStorage, sessionStorage, FakeObjectStore, FakeCursor } = makeTargets(log)
    const onChange = vi.fn()
    let frozen = false
    const uninstall = installCapture(targets, onChange, undefined, () => frozen)
    localStorage.setItem('a', '1')
    frozen = true
    localStorage.setItem('a', '2')
    localStorage.removeItem('a')
    localStorage.clear()
    expect(log.splice(0)).toEqual(['setItem:a'])
    const store = new FakeObjectStore('app-db')
    expect([store.put(), store.add(), store.delete(), store.clear()]).toEqual(Array(4).fill('harmless request'))
    expect(new FakeCursor(store).update()).toBe('harmless request')
    expect(log.splice(0)).toEqual(Array(5).fill('count'))
    expect(onChange).toHaveBeenCalledTimes(1)
    // Not the app's data: sync.js still has to write its own.
    sessionStorage.setItem('b', '1')
    new FakeObjectStore(SYNC_META_DB).put()
    expect(log).toEqual(['setItem:b', 'put'])
    uninstall()
  })
})
