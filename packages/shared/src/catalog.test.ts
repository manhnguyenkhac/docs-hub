import { describe, expect, it } from 'vitest'
import { CatalogQuerySchema, isStale, parseCatalogSearch, STALE_AFTER_DAYS } from './catalog.ts'

describe('isStale', () => {
  const now = Date.parse('2026-12-10T08:00:00Z')

  it.each([
    [null, false],
    ['2026-12-10', false],
    ['2026-09-11', false],
    ['2026-09-10', true],
    ['2025-01-01', true],
    ['not-a-date', false],
  ])('%j → %s', (verifiedAt, expected) => {
    expect(isStale(verifiedAt, now)).toBe(expected)
  })

  it('flags after 90 days', () => {
    expect(STALE_AFTER_DAYS).toBe(90)
  })
})

describe('parseCatalogSearch', () => {
  it('keeps valid values, trimmed', () => {
    expect(parseCatalogSearch({ q: ' cai dat ', project: 'Dự án A', type: 'runbook', status: 'active' })).toEqual({
      q: 'cai dat',
      project: 'Dự án A',
      type: 'runbook',
      status: 'active',
    })
  })

  it('drops each invalid value on its own', () => {
    expect(
      parseCatalogSearch({
        q: '   ',
        project: 'x'.repeat(101),
        type: 'slides',
        status: 42,
        other: 'kept out',
      }),
    ).toEqual({})
    expect(parseCatalogSearch({ q: 'x'.repeat(201), type: 'note' })).toEqual({ type: 'note' })
    expect(parseCatalogSearch({ q: 42 })).toEqual({ q: '42' })
  })

  it('returns every key, so a dropped value overrides the raw URL value', () => {
    expect(Object.keys(parseCatalogSearch({ q: 'x'.repeat(201), type: 'slides' })).sort()).toEqual([
      'project',
      'q',
      'status',
      'type',
    ])
  })

  it('never yields a project the API would refuse', () => {
    for (const project of ['', ' ', 'a'.repeat(100), 'a'.repeat(101), 'Dự án A']) {
      const parsed = parseCatalogSearch({ project })
      if (parsed.project !== undefined)
        expect(CatalogQuerySchema.safeParse({ project: parsed.project }).success).toBe(true)
    }
  })
})
