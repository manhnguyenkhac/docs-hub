import { expect, it } from 'vitest'
import { parseCompareSearch } from './compare-search'

it('keeps commits and drops anything else on its own', () => {
  const from = 'a1'.repeat(20)
  expect(parseCompareSearch({ from, to: 'b2'.repeat(20), x: 1 })).toEqual({ from, to: 'b2'.repeat(20) })
  for (const to of [undefined, 42, 'main', 'A1'.repeat(20), `${from}/../x`, [from]]) {
    expect(parseCompareSearch({ from, to })).toEqual({ from, to: undefined })
  }
})
