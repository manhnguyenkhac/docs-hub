import { describe, expect, it } from 'vitest'
import { compareTexts, type TextDiff } from './line-diff'

const OPTIONS = { kind: 'plain', maxRows: 1000, timeout: 5_000 } as const
const PREFIX = { equal: ' ', removed: '-', added: '+' }
const compare = (a: string, b: string, options = {}) => compareTexts(a, b, { ...OPTIONS, ...options }) as TextDiff
const show = (diff: TextDiff) => diff.hunks.map((hunk) => hunk.rows.map((row) => `${PREFIX[row.type]}${row.text}`))
const numbered = (count: number) => Array.from({ length: count }, (_, i) => `dòng ${i + 1}`)

describe('compareTexts', () => {
  it('shows the lines that differ with three lines around them and counts what it left out', () => {
    const before = numbered(40)
    const after = before.with(9, 'đã sửa').toSpliced(30, 0, 'thêm')
    const diff = compare(before.join('\n'), after.join('\n'))
    expect(show(diff)).toEqual([
      [' dòng 7', ' dòng 8', ' dòng 9', '-dòng 10', '+đã sửa', ' dòng 11', ' dòng 12', ' dòng 13'],
      [' dòng 28', ' dòng 29', ' dòng 30', '+thêm', ' dòng 31', ' dòng 32', ' dòng 33'],
    ])
    expect(diff.hunks.map((hunk) => hunk.skipped)).toEqual([6, 14])
    expect(diff).toMatchObject({ added: 2, removed: 1, shown: 3, hidden: 0 })
    expect(diff.hunks[1]?.rows.find((row) => row.type === 'added')).toMatchObject({ newNumber: 31 })
    expect(diff.hunks[1]?.rows.at(-1)).toMatchObject({ oldNumber: 33, newNumber: 34 })
  })

  it('numbers the lines it shows, also when the file has one long line', () => {
    const page = (text: string) => `<ul><li>Một</li><li>${text}</li><li>Ba</li></ul>`
    const diff = compare(page('Hai'), `<p>Mới</p>${page('Đã sửa')}`, { kind: 'markup' })
    expect(diff.formatted).toBe(true)
    expect(diff.hunks[0]?.rows.map(({ oldNumber, newNumber, text }) => [oldNumber, newNumber, text])).toEqual([
      [undefined, 1, '<p>Mới</p>'],
      [1, 2, '<ul>'],
      [2, 3, '<li>Một</li>'],
      [3, undefined, '<li>Hai</li>'],
      [undefined, 4, '<li>Đã sửa</li>'],
      [4, 5, '<li>Ba</li>'],
      [5, 6, '</ul>'],
    ])
  })

  it('joins changes that are close to each other', () => {
    const before = numbered(12)
    const after = before.with(2, 'x').with(8, 'y')
    expect(compare(before.join('\n'), after.join('\n')).hunks).toHaveLength(1)
  })

  it('handles a file that was added, removed, or is the same', () => {
    expect(show(compare('', 'a\nb'))).toEqual([['+a', '+b']])
    expect(show(compare('a\nb', ''))).toEqual([['-a', '-b']])
    expect(compare('a\nb', 'a\nb')).toEqual({
      hunks: [],
      added: 0,
      removed: 0,
      shown: 0,
      hidden: 0,
      formatted: false,
    })
  })

  it('reports differences that the shown text does not have', () => {
    expect(compare('a\r\nb\r\nc', 'a\nb\nc')).toMatchObject({ hunks: [], hidden: 2 })
    expect(compare('a\nb', 'a\nb\n')).toMatchObject({ hunks: [], hidden: 1 })
    const joined = compare('<p>a</p><p>b</p>', '<p>a</p>\n<p>b</p>', { kind: 'markup' })
    expect(joined).toMatchObject({ hunks: [], hidden: 1 })
  })

  it('shows white space inside a line and a byte order mark as a difference', () => {
    expect(compare('a  b', 'a b')).toMatchObject({ added: 1, removed: 1, hidden: 0 })
    expect(compare('\ufeffa', 'a')).toMatchObject({ added: 1, removed: 1, hidden: 0 })
  })

  it('shows a changed picture as one line', () => {
    const page = (letter: string) => `<p>x</p><img src="data:image/png;base64,${letter.repeat(40_000)}"><p>y</p>`
    const [rows] = show(compare(page('A'), page('B'), { kind: 'markup' }))
    expect(rows).toEqual([
      ' <p>x</p>',
      expect.stringMatching(/^-<img src="\[data:image\/png 29,3 KB #\w+\]">$/),
      expect.stringMatching(/^\+<img src="\[data:image\/png 29,3 KB #\w+\]">$/),
      ' <p>y</p>',
    ])
  })

  it('stops at the row limit, shares the room between both sides and still counts everything', () => {
    const diff = compare(numbered(500).join('\n'), numbered(400).join('!\n'), { maxRows: 100 })
    const rows = diff.hunks.flatMap((hunk) => hunk.rows)
    expect(rows.filter((row) => row.type === 'removed')).toHaveLength(50)
    expect(rows.filter((row) => row.type === 'added')).toHaveLength(50)
    expect(diff.shown).toBe(100)
    expect(diff.removed).toBeGreaterThanOrEqual(499)
  })

  it('compares a rewritten file quickly', () => {
    const side = (word: string) =>
      numbered(20_000)
        .map((line, i) => (i % 50 === 0 ? line : `${word} ${line}`))
        .join('\n')
    const started = performance.now()
    const diff = compare(side('cũ'), side('mới'))
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(diff).toMatchObject({ added: 19_600, removed: 19_600 })
  })

  it('gives up in time when the files share their lines in another order', () => {
    const lines = numbered(30_000)
    const mixed = lines.map((_, i) => lines[(i * 7919) % lines.length])
    const started = performance.now()
    expect(compareTexts(lines.join('\n'), mixed.join('\n'), { ...OPTIONS, timeout: 200 })).toBeNull()
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})
