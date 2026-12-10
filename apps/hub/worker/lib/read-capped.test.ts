import { describe, expect, it } from 'vitest'
import { readBytesCapped } from './read-capped.ts'

function streamOf(...chunks: number[]): { stream: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let cancelled = false
  let index = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const size = chunks[index++]
      if (size === undefined) controller.close()
      else controller.enqueue(new Uint8Array(size).fill(index))
    },
    cancel() {
      cancelled = true
    },
  })
  return { stream, cancelled: () => cancelled }
}

describe('readBytesCapped', () => {
  it('joins the chunks of a body within the cap', async () => {
    const { stream } = streamOf(3, 2)
    expect(await readBytesCapped(stream, 5)).toEqual(new Uint8Array([1, 1, 1, 2, 2]))
  })

  it('returns null and cancels the stream once the body passes the cap', async () => {
    const { stream, cancelled } = streamOf(3, 3, 3)
    expect(await readBytesCapped(stream, 5)).toBeNull()
    expect(cancelled()).toBe(true)
  })

  it('reads a missing body as empty', async () => {
    expect(await readBytesCapped(null, 5)).toEqual(new Uint8Array())
  })
})
