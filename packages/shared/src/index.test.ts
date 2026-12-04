import { describe, expect, it } from 'vitest'
import { isValidSlug } from './index'

describe('isValidSlug', () => {
  it.each(['a', 'demo', 'runbook-2026', 'a1b2'])('accepts %s', (slug) => {
    expect(isValidSlug(slug)).toBe(true)
  })

  it.each(['', '-start', 'end-', 'Upper', 'has_underscore', 'co-dau-ạ', 'a'.repeat(41), 'main', 'hub'])(
    'rejects %j',
    (slug) => {
      expect(isValidSlug(slug)).toBe(false)
    },
  )
})
