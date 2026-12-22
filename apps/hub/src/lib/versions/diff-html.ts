import { html } from 'diff2html'
import type { DiffFile, DiffLine } from 'diff2html/lib/types'
import { formatNumber } from './labels'
import type { DiffHunk, DiffRow } from './line-diff'

// Turns a comparison into HTML with diff2html. Page content is untrusted: diff2html gets it as data (not as a patch to
// parse, where a line could pass for a header) and escapes every line. File names never go in here, React shows them.

/** Longer lines are cut to the part around the first difference. */
const MAX_LINE = 2000
/** Text shown in front of the first difference of a cut line. */
const LEAD = 200

/**
 * Characters that show as nothing or reorder the text around them (bidirectional controls), so that a line can look
 * different from what it holds. Tabs and the joiners used by emoji stay as they are.
 */
const INVISIBLE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this makes visible
  /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g

export function revealInvisible(text: string): string {
  return text.replace(INVISIBLE, (character) => {
    const code = character.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
    return `⟨U+${code}⟩`
  })
}

function cutLine(text: string, from: number): string {
  if (text.length <= MAX_LINE) return text
  const start = Math.max(0, Math.min(from - LEAD, text.length - MAX_LINE))
  const rest = text.length - start - MAX_LINE
  const before = start > 0 ? `⟨${formatNumber(start)} ký tự⟩…` : ''
  const after = rest > 0 ? `…⟨${formatNumber(rest)} ký tự⟩` : ''
  return `${before}${text.slice(start, start + MAX_LINE)}${after}`
}

function firstDifference(a: string, b: string): number {
  let index = 0
  while (index < a.length && index < b.length && a[index] === b[index]) index++
  return index
}

/** Removed and added lines that follow each other are the old and new version of a line, in order, as diff2html pairs them. */
function rowTexts(rows: DiffRow[]): string[] {
  const texts = rows.map((row) => row.text)
  let at = 0
  while (at < rows.length) {
    const removed = at
    while (rows[at]?.type === 'removed') at++
    const added = at
    while (rows[at]?.type === 'added') at++
    for (let i = 0; i < Math.max(added - removed, at - added); i++) {
      const oldText = removed + i < added ? texts[removed + i] : undefined
      const newText = added + i < at ? texts[added + i] : undefined
      const difference = oldText !== undefined && newText !== undefined ? firstDifference(oldText, newText) : 0
      if (oldText !== undefined) texts[removed + i] = cutLine(oldText, difference)
      if (newText !== undefined) texts[added + i] = cutLine(newText, difference)
    }
    if (at === removed) {
      texts[at] = cutLine(texts[at] ?? '', 0)
      at++
    }
  }
  return texts.map(revealInvisible)
}

const PREFIX = { equal: ' ', removed: '-', added: '+' } as const
const LINE_TYPE = { equal: 'context', removed: 'delete', added: 'insert' } as const

export function renderDiff(hunks: DiffHunk[]): string {
  const file: DiffFile = {
    oldName: 'file',
    newName: 'file',
    addedLines: 0,
    deletedLines: 0,
    isCombined: false,
    isGitDiff: true,
    language: '',
    blocks: hunks.map(({ skipped, rows }) => {
      const texts = rowTexts(rows)
      return {
        oldStartLine: rows[0]?.oldNumber ?? 0,
        newStartLine: rows[0]?.newNumber ?? 0,
        header: skipped > 0 ? `⋯ ${formatNumber(skipped)} dòng giống nhau` : 'Đầu file',
        lines: rows.map(
          (row, i) =>
            ({
              type: LINE_TYPE[row.type],
              content: `${PREFIX[row.type]}${texts[i]}`,
              oldNumber: row.oldNumber,
              newNumber: row.newNumber,
            }) as DiffLine,
        ),
      }
    }),
  }
  const markup = html([file], {
    drawFileList: false,
    outputFormat: 'line-by-line',
    matching: 'lines',
    // Pairing similar lines compares every pair of a block: bounded, so a large rewritten block stays fast.
    matchingMaxComparisons: 400,
    maxLineLengthHighlight: 1000,
    diffStyle: 'word',
    wrapLines: true,
  })
  // Several files can be open at once and all have the same made-up name, so the same id.
  return markup.replace(/ id="d2h-\d+"/, '')
}
