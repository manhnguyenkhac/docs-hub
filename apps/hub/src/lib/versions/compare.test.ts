import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { COMPARE_TIMEOUT_MS, type CompareJob, type CompareResult, compareFiles } from './compare'

/** A worker that answers when the test says so. */
class FakeWorker extends EventTarget {
  static all: FakeWorker[] = []
  job: CompareJob | undefined
  terminated = false

  constructor() {
    super()
    FakeWorker.all.push(this)
  }
  postMessage(job: CompareJob) {
    this.job = job
  }
  terminate() {
    this.terminated = true
  }
  answer(data: CompareResult) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

const job = (maxRows: number): CompareJob => ({ oldBlob: null, newBlob: null, kind: 'plain', maxRows })
/** `maxRows` of the jobs that have a worker now or had one, in order. */
const started = () => FakeWorker.all.map((worker) => worker.job?.maxRows)
const settle = () => vi.advanceTimersByTimeAsync(0)
const NOT_TEXT = { status: 'not-text' } as const

beforeEach(() => {
  FakeWorker.all = []
  vi.stubGlobal('Worker', FakeWorker)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('runs two workers at a time and the others in order', async () => {
  const { signal } = new AbortController()
  const results = [1, 2, 3, 4].map((rows) => compareFiles(job(rows), signal))
  await settle()
  expect(started()).toEqual([1, 2])
  FakeWorker.all[1]?.answer(NOT_TEXT)
  await settle()
  expect(started()).toEqual([1, 2, 3])
  for (const index of [0, 2]) FakeWorker.all[index]?.answer(NOT_TEXT)
  await settle()
  expect(started()).toEqual([1, 2, 3, 4])
  FakeWorker.all[3]?.answer(NOT_TEXT)
  expect(await Promise.all(results)).toEqual(Array(4).fill(NOT_TEXT))
  expect(FakeWorker.all.every((worker) => worker.terminated)).toBe(true)
})

it('says that the time ran out, and counts it from the start of the worker', async () => {
  const { signal } = new AbortController()
  const results = [1, 2, 3].map((rows) => compareFiles(job(rows), signal))
  await vi.advanceTimersByTimeAsync(COMPARE_TIMEOUT_MS)
  expect(await Promise.all(results.slice(0, 2))).toEqual(Array(2).fill({ status: 'timeout' }))
  await settle()
  // The third one waited as long as the others worked, and still gets its own time.
  expect(started()).toEqual([1, 2, 3])
  FakeWorker.all[2]?.answer(NOT_TEXT)
  expect(await results[2]).toEqual(NOT_TEXT)
})

it('gives up its place when a file is closed before or during its turn', async () => {
  const { signal } = new AbortController()
  const closing = [new AbortController(), new AbortController()] as const
  const first = compareFiles(job(1), closing[0].signal)
  const second = compareFiles(job(2), signal)
  const third = compareFiles(job(3), closing[1].signal)
  const fourth = compareFiles(job(4), signal)
  await settle()
  closing[1].abort(new Error('closed'))
  await expect(third).rejects.toThrow('closed')
  closing[0].abort(new Error('closed'))
  await expect(first).rejects.toThrow('closed')
  await settle()
  expect(started()).toEqual([1, 2, 4])
  expect(FakeWorker.all[0]?.terminated).toBe(true)
  for (const index of [1, 2]) FakeWorker.all[index]?.answer(NOT_TEXT)
  await Promise.all([second, fourth])
})
