import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ConnectDeps, connect, STATE_RETRY_MS } from './connect'
import type { SyncState } from './transport'

type Answer = { status: number; state: SyncState | null }

function setup(answers: Answer[]) {
  const events = new EventTarget()
  let stopped = false
  const calls: string[] = []
  const deps: ConnectDeps = {
    fetchState: vi.fn(async () => {
      const answer = answers.shift()
      if (!answer) throw new Error('no more answers')
      calls.push(`fetch:${answer.status}`)
      return answer
    }),
    offline: vi.fn(),
    enable: vi.fn(async () => {
      calls.push('enable')
    }),
    disable: vi.fn((status: number) => {
      calls.push(`disable:${status}`)
      stopped = true
    }),
    stopped: () => stopped,
    events,
    warn: vi.fn(),
  }
  return {
    deps,
    calls,
    events,
    stop() {
      stopped = true
    },
  }
}

const state: SyncState = { enabled: true, skew: 0, hubPage: null, reset: 0, latest: null, history: [] }
const enabled: Answer = { status: 200, state }

describe('connect', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('enables sync on 200 with enabled: true', async () => {
    const t = setup([enabled])
    await connect(t.deps)
    expect(t.calls).toEqual(['fetch:200', 'enable'])
    expect(t.deps.offline).not.toHaveBeenCalled()
  })

  for (const status of [401, 403, 404, 405, 408, 410, 429]) {
    it(`turns sync off on ${status} without retrying`, async () => {
      const t = setup([{ status, state: null }, enabled])
      await connect(t.deps)
      await vi.advanceTimersByTimeAsync(STATE_RETRY_MS * 2)
      expect(t.calls).toEqual([`fetch:${status}`, `disable:${status}`])
    })
  }

  it('turns sync off on 200 with an invalid body or enabled: false', async () => {
    const t = setup([{ status: 200, state: null }])
    await connect(t.deps)
    const u = setup([{ status: 200, state: { ...state, enabled: false } }])
    await connect(u.deps)
    expect([...t.calls, ...u.calls]).toEqual(['fetch:200', 'disable:200', 'fetch:200', 'disable:200'])
  })

  it('retries a 5xx after STATE_RETRY_MS', async () => {
    const t = setup([{ status: 503, state: null }, enabled])
    await connect(t.deps)
    await vi.advanceTimersByTimeAsync(STATE_RETRY_MS - 1)
    expect(t.calls).toEqual(['fetch:503'])
    await vi.advanceTimersByTimeAsync(1)
    expect(t.calls).toEqual(['fetch:503', 'fetch:200', 'enable'])
  })

  it('retries a network error as soon as the browser is online, once', async () => {
    const t = setup([{ status: 0, state: null }, enabled])
    await connect(t.deps)
    t.events.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(t.calls).toEqual(['fetch:0', 'fetch:200', 'enable'])
    // The timer was cleared and the listener removed: no second retry.
    t.events.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(STATE_RETRY_MS * 2)
    expect(t.deps.fetchState).toHaveBeenCalledTimes(2)
  })

  it('keeps retrying while errors continue', async () => {
    const t = setup([{ status: 0, state: null }, { status: 500, state: null }, enabled])
    await connect(t.deps)
    await vi.advanceTimersByTimeAsync(STATE_RETRY_MS * 2)
    expect(t.calls).toEqual(['fetch:0', 'fetch:500', 'fetch:200', 'enable'])
    expect(t.deps.offline).toHaveBeenCalledTimes(2)
  })

  it('a pending retry does nothing once sync was torn down', async () => {
    const t = setup([{ status: 0, state: null }, enabled])
    await connect(t.deps)
    t.stop()
    await vi.advanceTimersByTimeAsync(STATE_RETRY_MS)
    expect(t.calls).toEqual(['fetch:0'])
  })
})
