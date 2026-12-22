import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchInput } from './input'

const NOTICE = 'a notice of sync.js'

/** `dialogMs`: how long a dialog of the browser stays open; 0: the browser does not show it. */
function setup(dialogMs = 30_000) {
  const listeners = new Map<string, (event: Event) => void>()
  /** A dialog of the browser: the owner answers it, which sends no event to the page. */
  const answer = (value: unknown) =>
    function (this: unknown) {
      t.advance(dialogMs)
      return value
    }
  const win = {
    performance: { now: () => steady },
    addEventListener: (type: string, listener: (event: Event) => void, capture: boolean) => {
      expect(capture).toBe(true)
      listeners.set(type, listener)
    },
    alert: answer(undefined),
    confirm: answer(true),
    prompt: answer('tên mới'),
  } as unknown as Window
  let steady = 1_000
  const sinceInput = watchInput(win, (target) => (target as unknown) === NOTICE)
  const t = {
    win,
    sinceInput,
    /** What the browser sends after something the owner did; `over` for anything else. */
    fire: (type: string, over: Record<string, unknown> = {}) =>
      listeners.get(type)?.({ type, isTrusted: true, isPrimary: true, target: 'page', ...over } as unknown as Event),
    /** The clock of the device can be set, and the steady one can stand still while it sleeps. */
    advance(wall: number, steadyToo = wall) {
      vi.setSystemTime(Date.now() + wall)
      steady += steadyToo
    },
  }
  return t
}

describe('watchInput', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('counts from the last thing the owner did', () => {
    const t = setup()
    expect(t.sinceInput()).toBe(Number.POSITIVE_INFINITY)
    for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'input', 'drop', 'paste']) {
      t.advance(60_000)
      t.fire(type, { key: 'a' })
      expect(t.sinceInput(), type).toBe(0)
      t.advance(500)
      expect(t.sinceInput(), type).toBe(500)
    }
  })

  it('counts the answer to a dialog of the browser, however long the owner took: what follows is his doing', () => {
    const t = setup()
    t.fire('click')
    expect(t.win.confirm('Xoá hết?')).toBe(true)
    expect(t.sinceInput()).toBe(0)
    expect(t.win.prompt('Tên?')).toBe('tên mới')
    t.win.alert('Đã lưu')
    expect(t.sinceInput()).toBe(0)
  })

  it('a dialog that the browser does not show returns at once, and counts for nothing', () => {
    // Called while the page is left, in a sandboxed frame, or after "do not show more dialogs".
    for (const dialogMs of [0, 199]) {
      const t = setup(dialogMs)
      t.fire('click')
      t.advance(60_000)
      t.win.confirm('Xoá hết?')
      t.win.prompt('Tên?')
      t.win.alert('Đã lưu')
      expect(t.sinceInput()).toBe(60_000 + 3 * dialogMs)
    }
  })

  it('ignores what a script sends, what happens in a notice of sync.js, and keys that write nothing', () => {
    const t = setup()
    t.fire('click', { isTrusted: false })
    t.fire('click', { target: NOTICE })
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'F5']) t.fire('keydown', { key })
    t.fire('keydown', { key: 'r', ctrlKey: true })
    t.fire('keydown', { key: 'R', metaKey: true })
    expect(t.sinceInput()).toBe(Number.POSITIVE_INFINITY)
    t.fire('keydown', { key: 'r' })
    expect(t.sinceInput()).toBe(0)
  })

  it('a touch that becomes a scroll does not count; what came before it still does', () => {
    const t = setup()
    t.fire('pointerdown')
    t.fire('pointercancel')
    expect(t.sinceInput()).toBe(Number.POSITIVE_INFINITY)
    t.fire('pointerdown')
    t.fire('pointerup')
    t.advance(3_000)
    t.fire('pointerdown')
    t.fire('pointercancel')
    expect(t.sinceInput()).toBe(3_000)
  })

  it('trusts neither a clock that is set back nor one that stands still', () => {
    const t = setup()
    t.fire('keydown', { key: 'a' })
    t.advance(-3_600_000, 60_000)
    expect(t.sinceInput()).toBe(60_000)
    t.fire('keydown', { key: 'a' })
    t.advance(3_600_000, 0)
    expect(t.sinceInput()).toBe(3_600_000)
  })
})
