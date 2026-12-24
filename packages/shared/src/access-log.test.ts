import { describe, expect, it } from 'vitest'
import { AccessLogQuerySchema, parseAccessLogSearch } from './access-log.ts'

describe('AccessLogQuerySchema', () => {
  it('reads the cursor and ignores unknown parameters', () => {
    expect(
      AccessLogQuerySchema.parse({ slug: 'so-tay', kind: 'denied', before: '1766371200000-12', khac: '1' }),
    ).toEqual({ slug: 'so-tay', kind: 'denied', before: { at: 1_766_371_200_000, id: 12 } })
    expect(AccessLogQuerySchema.parse({})).toEqual({})
  })
})

describe('parseAccessLogSearch', () => {
  it('drops each invalid value on its own, so an old bookmark still opens the log', () => {
    expect(parseAccessLogSearch({ slug: 'Sai_Slug', kind: 'denied' })).toEqual({ slug: undefined, kind: 'denied' })
    expect(parseAccessLogSearch({ slug: 'so-tay', kind: 'khac' })).toEqual({ slug: 'so-tay', kind: undefined })
  })

  it('names every key, so that a dropped value does not come back from the raw URL', () => {
    expect(Object.keys(parseAccessLogSearch({ khac: 1 }))).toEqual(['slug', 'kind'])
  })

  it('reads a slug of digits, which the router decodes as a number', () => {
    expect(parseAccessLogSearch({ slug: 2026 })).toEqual({ slug: '2026', kind: undefined })
  })
})
