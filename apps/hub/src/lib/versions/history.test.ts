import type { PageVersion } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { deployState, flattenVersions, newestCount, previousVersion, unsettledCommits } from './history'

const version = (letter: string, deployStatus: PageVersion['deployStatus'] = null): PageVersion => ({
  commit: letter.repeat(40),
  message: `Bản ${letter}`,
  createdAt: '2026-12-01T00:00:00.000Z',
  source: 'push',
  deployStatus,
  current: false,
})

describe('flattenVersions', () => {
  it('keeps the order and drops a version that is in two pages', () => {
    const pages = [
      { versions: [version('a'), version('b')], nextPage: 2 },
      { versions: [version('b'), version('c')], nextPage: null },
    ]
    expect(flattenVersions(pages).map((entry) => entry.commit[0])).toEqual(['a', 'b', 'c'])
  })
})

it('previousVersion finds the next older version among the loaded ones', () => {
  const versions = [version('a'), version('b')]
  expect(previousVersion(versions, 'a'.repeat(40))?.commit[0]).toBe('b')
  expect(previousVersion(versions, 'b'.repeat(40))).toBeUndefined()
  expect(previousVersion(versions, 'c'.repeat(40))).toBeUndefined()
})

describe('newestCount', () => {
  const versions = [...'abcdefgh'].map((letter) => version(letter))

  const commit = (letter: string) => letter.repeat(40)

  it('folds a long history and leaves a short one as it is', () => {
    expect(newestCount(versions, [])).toBe(5)
    expect(newestCount(versions.slice(0, 3), [])).toBe(3)
    expect(newestCount([], [commit('a')])).toBe(0)
  })

  it('reaches down to the oldest of the versions that have to stay in sight', () => {
    expect(newestCount(versions, [commit('b')])).toBe(5)
    expect(newestCount(versions, [commit('g'), commit('f')])).toBe(7)
    expect(newestCount(versions, [null, undefined, commit('z')])).toBe(5)
  })

  it('takes no row away when newer versions arrive', () => {
    const newer = [version('y'), version('x'), ...versions]
    expect(newestCount(newer, [commit('e')])).toBe(7)
  })
})

describe('deployState', () => {
  const state = (...versions: PageVersion[]) => deployState(versions, 'b'.repeat(40))

  it('waits for a version that is not listed, has no record or is being deployed', () => {
    expect(state(version('a', 'pending'))).toBe('waiting')
    expect(state(version('b'))).toBe('waiting')
    expect(state(version('b', 'pending'), version('a', 'live'))).toBe('waiting')
  })

  it('reports the result, also while a newer version is on its way', () => {
    expect(state(version('b', 'live'), version('a', 'live'))).toBe('live')
    expect(state(version('a', 'pending'), version('b', 'live'))).toBe('live')
    expect(state(version('a', 'failed'), version('b', 'failed'))).toBe('failed')
  })

  it('is replaced once a newer version runs: its own deploy may never report', () => {
    expect(state(version('a', 'live'), version('b', 'pending'))).toBe('replaced')
    expect(state(version('a', 'live'), version('b', 'failed'))).toBe('replaced')
  })
})

describe('unsettledCommits', () => {
  const NOW = Date.parse('2026-12-01T00:01:00.000Z')
  const unsettled = (versions: PageVersion[], now = NOW, made?: string) =>
    unsettledCommits(versions, now, made?.repeat(40)).map((commit) => commit[0])

  it('names every version that is being deployed', () => {
    expect(unsettled([version('a', 'live'), version('b', 'pending')])).toEqual(['b'])
    expect(unsettled([version('a', 'live'), version('b'), version('c', 'failed')])).toEqual([])
    expect(unsettled([])).toEqual([])
  })

  it('waits for the deploy record of a new version, but not of an old one', () => {
    expect(unsettled([version('a')])).toEqual(['a'])
    expect(unsettled([version('a')], NOW + 10 * 60_000)).toEqual([])
  })

  it('adds the version the screen made until it has a result', () => {
    expect(unsettled([version('a', 'live')], NOW, 'b')).toEqual(['b'])
    expect(unsettled([version('b', 'pending')], NOW, 'b')).toEqual(['b'])
    expect(unsettled([version('b', 'failed')], NOW, 'b')).toEqual([])
  })
})
