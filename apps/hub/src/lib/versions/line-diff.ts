import { diffArrays } from 'diff'
import { isFormatted, type SourceKind, type SourceLine, toSourceLines } from './source-lines'

// Line by line comparison of two texts, folded to the lines that differ and a little context (T4.4).

/** Equal lines shown around a difference. */
const CONTEXT_LINES = 3

export interface DiffRow {
  type: 'equal' | 'removed' | 'added'
  text: string
  /**
   * Number of the line on the side(s) that have it, counted as they are shown: with the line breaks added for reading
   * (`formatted`) the numbers of the file itself would be the same for a whole minified page.
   */
  oldNumber?: number
  newNumber?: number
}

export interface DiffHunk {
  /** Equal lines left out between the previous hunk (or the start of the file) and this one. */
  skipped: number
  rows: DiffRow[]
}

export interface TextDiff {
  hunks: DiffHunk[]
  /** Lines that differ, in all and in `hunks` (fewer when `maxRows` cut the result). */
  added: number
  removed: number
  shown: number
  /**
   * Lines that look the same although the original text differs: another line ending (CRLF or LF), or a line break that
   * is in one file and was added for reading in the other. They are not in `hunks`, so the screen has to mention them.
   */
  hidden: number
  /** Long lines were broken up for reading, in either file. */
  formatted: boolean
}

/** Gives equal lines equal numbers, so that comparing two lines costs the same however long they are. */
function numberLines(oldLines: SourceLine[], newLines: SourceLine[]): [number[], number[]] {
  const ids = new Map<string, number>()
  const idOf = ({ text }: SourceLine) => {
    const id = ids.get(text) ?? ids.size
    ids.set(text, id)
    return id
  }
  return [oldLines.map(idOf), newLines.map(idOf)]
}

/** Pairs of equal lines `[old index, new index]` in order, or null when jsdiff does not finish in time. */
function matchLines(oldIds: number[], newIds: number[], timeout: number): [number, number][] | null {
  // A line that only one side has is never part of a match. Leaving those out does not change the result and keeps a
  // rewritten file fast: jsdiff takes time in proportion to the number of differences.
  const inOld = new Set(oldIds)
  const inNew = new Set(newIds)
  const oldKept = [...oldIds.keys()].filter((index) => inNew.has(oldIds[index] as number))
  const newKept = [...newIds.keys()].filter((index) => inOld.has(newIds[index] as number))
  const changes = diffArrays(
    oldKept.map((index) => oldIds[index]),
    newKept.map((index) => newIds[index]),
    { timeout },
  )
  if (!changes) return null
  const pairs: [number, number][] = []
  let oldAt = 0
  let newAt = 0
  for (const change of changes) {
    if (change.removed) oldAt += change.count
    else if (change.added) newAt += change.count
    else {
      for (let i = 0; i < change.count; i++) pairs.push([oldKept[oldAt++] as number, newKept[newAt++] as number])
    }
  }
  return pairs
}

/** A run of lines that differ: `[oldFrom, oldTo)` was replaced by `[newFrom, newTo)`. */
interface Change {
  oldFrom: number
  oldTo: number
  newFrom: number
  newTo: number
}

function changesBetween(pairs: [number, number][], oldLength: number, newLength: number): Change[] {
  const changes: Change[] = []
  let oldFrom = 0
  let newFrom = 0
  for (const [oldTo, newTo] of [...pairs, [oldLength, newLength] as const]) {
    if (oldTo > oldFrom || newTo > newFrom) changes.push({ oldFrom, oldTo, newFrom, newTo })
    oldFrom = oldTo + 1
    newFrom = newTo + 1
  }
  return changes
}

/**
 * Compares two texts line by line. At most about `maxRows` differing lines are returned. Null when the texts are too
 * different to finish within `timeout` milliseconds.
 */
export function compareTexts(
  oldText: string,
  newText: string,
  { kind, maxRows, timeout }: { kind: SourceKind; maxRows: number; timeout: number },
): TextDiff | null {
  const oldLines = toSourceLines(oldText, kind)
  const newLines = toSourceLines(newText, kind)
  const pairs = matchLines(...numberLines(oldLines, newLines), timeout)
  if (!pairs) return null

  const rawOf = (text: string, line: SourceLine | undefined) => text.slice(line?.start, line?.end)
  let hidden = 0
  for (const [oldIndex, newIndex] of pairs) {
    if (rawOf(oldText, oldLines[oldIndex]) !== rawOf(newText, newLines[newIndex])) hidden++
  }

  const changes = changesBetween(pairs, oldLines.length, newLines.length)
  const formatted = isFormatted(oldText, oldLines) || isFormatted(newText, newLines)
  const diff: TextDiff = { hunks: [], added: 0, removed: 0, shown: 0, hidden, formatted }
  for (const change of changes) {
    diff.removed += change.oldTo - change.oldFrom
    diff.added += change.newTo - change.newFrom
  }

  const removedRow = (index: number): DiffRow => {
    const line = oldLines[index] as SourceLine
    return { type: 'removed', text: line.text, oldNumber: index + 1 }
  }
  const addedRow = (index: number): DiffRow => {
    const line = newLines[index] as SourceLine
    return { type: 'added', text: line.text, newNumber: index + 1 }
  }
  /** Equal lines are walked on the new side; `shift` gives the old one. */
  const equalRows = (from: number, to: number, shift: number): DiffRow[] =>
    newLines.slice(from, to).map((line, i) => ({
      type: 'equal',
      text: line.text,
      oldNumber: from + i + shift + 1,
      newNumber: from + i + 1,
    }))

  let hunk: DiffHunk | null = null
  /** First equal line (new side) after the last change. */
  let after = 0
  for (const change of changes) {
    const shift = change.oldFrom - change.newFrom
    const gap = change.newFrom - after
    if (hunk && gap <= 2 * CONTEXT_LINES) {
      hunk.rows.push(...equalRows(after, change.newFrom, shift))
    } else {
      const before = Math.min(CONTEXT_LINES, gap)
      if (hunk) hunk.rows.push(...equalRows(after, after + CONTEXT_LINES, shift))
      if (diff.shown >= maxRows) {
        hunk = null
        break
      }
      hunk = {
        skipped: gap - before - (hunk ? CONTEXT_LINES : 0),
        rows: equalRows(change.newFrom - before, change.newFrom, shift),
      }
      diff.hunks.push(hunk)
    }
    after = change.newTo

    // When a change does not fit, both sides get a share of the room.
    const removed = change.oldTo - change.oldFrom
    const added = change.newTo - change.newFrom
    const room = Math.max(0, maxRows - diff.shown)
    const removedShown = Math.min(removed, Math.max(Math.ceil(room / 2), room - added))
    const addedShown = Math.min(added, room - removedShown)
    for (let i = 0; i < removedShown; i++) hunk.rows.push(removedRow(change.oldFrom + i))
    for (let i = 0; i < addedShown; i++) hunk.rows.push(addedRow(change.newFrom + i))
    diff.shown += removedShown + addedShown
    if (removedShown < removed || addedShown < added) {
      hunk = null
      break
    }
  }
  if (hunk) {
    const last = changes.at(-1) as Change
    hunk.rows.push(...equalRows(after, after + CONTEXT_LINES, last.oldTo - last.newTo))
  }
  return diff
}
