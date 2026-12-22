import { formatBytes } from './labels'

// Cuts a text file into the lines the comparison shows (T4.4). Generated pages are often minified or carry megabytes
// of base64 pictures, so long data URIs become a short placeholder and minified HTML/CSS/JS gets extra line breaks.
// This is for reading only and nothing is dropped: every line keeps the range of the original text it stands for
// (`start`–`end`), and these ranges cover the whole file. Two lines that look the same can therefore still be checked
// against the original text (see compareTexts).

export type SourceKind = 'markup' | 'code' | 'plain'

export interface SourceLine {
  /** What is compared and shown: placeholders instead of data URIs, no line ending. */
  text: string
  /** Range in the original text, line ending included. */
  start: number
  end: number
}

interface ShortenedText {
  text: string
  /** Placeholders in order: where each one ends in `text` and how many original characters it stands for beyond its own. */
  cuts: { end: number; removed: number }[]
}

const DATA_URI_HEAD = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[a-z0-9-]+=[a-z0-9._-]{1,40})*;base64,/gi
const NOT_BASE64 = /[^A-Za-z0-9+/=]/g
/** A shorter payload stays as it is. */
const MIN_PAYLOAD = 64

/** A code line longer than this gets line breaks; shorter lines are taken as written by hand. */
const LONG_CODE_LINE = 200

/** Tags that stay inside the line of text around them; every other tag starts a line. */
const INLINE_TAGS = new Set(
  (
    'a abbr b bdi bdo br button cite code data del dfn em font i input ins kbd label mark q s samp small span strong ' +
    'sub sup time tspan u var wbr'
  ).split(' '),
)

/** 53-bit string hash (cyrb53): a short name for a payload, not a security check. */
function hashOf(text: string, start: number, end: number): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0').slice(0, 10)
}

/** Replaces each long `data:…;base64,…` by `[data:image/png 12,3 KB #a1b2c3d4e5]`. */
export function shortenDataUris(raw: string): ShortenedText {
  const parts: string[] = []
  const cuts: ShortenedText['cuts'] = []
  let length = 0
  let copied = 0
  DATA_URI_HEAD.lastIndex = 0
  for (let head = DATA_URI_HEAD.exec(raw); head; head = DATA_URI_HEAD.exec(raw)) {
    const payload = DATA_URI_HEAD.lastIndex
    // Searching for the first other character takes no backtracking, however long the payload is.
    NOT_BASE64.lastIndex = payload
    const end = NOT_BASE64.exec(raw)?.index ?? raw.length
    DATA_URI_HEAD.lastIndex = end
    if (end - payload < MIN_PAYLOAD) continue
    const padding = raw.endsWith('==', end) ? 2 : raw.endsWith('=', end) ? 1 : 0
    const bytes = Math.floor(((end - payload) * 3) / 4) - padding
    const label = `[data:${(head[1] ?? 'text/plain').toLowerCase()} ${formatBytes(bytes)} #${hashOf(raw, head.index, end)}]`
    const before = raw.slice(copied, head.index)
    parts.push(before, label)
    length += before.length + label.length
    cuts.push({ end: length, removed: end - head.index - label.length })
    copied = end
  }
  parts.push(raw.slice(copied))
  return { text: parts.join(''), cuts }
}

const TAG = /<(?:!--|(\/?)([a-z][a-z0-9:-]*))/gi
const CODE_BREAK = /[{;]|}[),;\]]*/g

/** Adds the places where a long piece of CSS, JavaScript or JSON breaks; `offset` is where the piece starts. */
function breakCode(code: string, offset: number, breaks: number[]): void {
  if (code.length <= LONG_CODE_LINE) return
  for (const match of code.matchAll(CODE_BREAK)) breaks.push(offset + match.index + match[0].length)
}

/**
 * Finds the line breaks to add to one line of HTML or SVG: before an opening tag and after a closing tag, except tags
 * inside running text. The rule looks at each tag alone, so an edit never moves the breaks of the lines around it.
 * `closing` is the end tag (`</script`, `</style`) the line starts inside of, and the function returns the one the
 * next line starts inside of.
 */
function breakMarkup(line: string, closing: string, breaks: number[]): string {
  let position = 0
  let inside = closing
  while (position < line.length) {
    if (inside) {
      const found = line.slice(position).toLowerCase().indexOf(inside)
      const end = found === -1 ? line.length : position + found
      breakCode(line.slice(position, end), position, breaks)
      if (found === -1) return inside
      inside = ''
      position = end
    }
    TAG.lastIndex = position
    const tag = TAG.exec(line)
    if (!tag) return ''
    position = TAG.lastIndex
    const name = tag[2]?.toLowerCase() ?? ''
    if (INLINE_TAGS.has(name)) continue
    if (tag[1]) {
      const close = line.indexOf('>', position)
      if (close !== -1) breaks.push(close + 1)
    } else {
      breaks.push(tag.index)
      if (name === 'script' || name === 'style') inside = `</${name}`
    }
  }
  return inside
}

/** Cheap on long lines: a slice shares its text and `trim` only looks at the ends. */
const isBlank = (text: string, from: number, to?: number) => text.slice(from, to).trim() === ''

/** Whether a line break was added somewhere for reading. */
export const isFormatted = (raw: string, lines: SourceLine[]) =>
  lines.some((line) => line.end < raw.length && raw[line.end - 1] !== '\n')

/** Splits a file into lines; `kind` says which extra line breaks make it readable. */
export function toSourceLines(raw: string, kind: SourceKind): SourceLine[] {
  const { text, cuts } = shortenDataUris(raw)
  const lines: SourceLine[] = []
  // Positions only grow, so the original offset is tracked along the way. No break falls inside a placeholder.
  let nextCut = 0
  let removed = 0
  let start = 0
  const push = (line: string, end: number) => {
    for (let cut = cuts[nextCut]; cut && cut.end <= end; cut = cuts[++nextCut]) removed += cut.removed
    lines.push({ text: line, start, end: end + removed })
    start = end + removed
  }

  let closing = ''
  let from = 0
  while (from < text.length) {
    const newline = text.indexOf('\n', from)
    const next = newline === -1 ? text.length : newline + 1
    const contentEnd = newline === -1 ? next : newline > from && text[newline - 1] === '\r' ? newline - 1 : newline
    const line = text.slice(from, contentEnd)
    const breaks: number[] = []
    if (kind === 'markup') closing = breakMarkup(line, closing, breaks)
    else if (kind === 'code') breakCode(line, 0, breaks)
    let piece = 0
    for (const at of breaks) {
      // No line of only white space: indentation stays in front of its tag and trailing blanks stay behind it.
      if (at <= piece || isBlank(line, piece, at) || isBlank(line, at)) continue
      push(line.slice(piece, at), from + at)
      piece = at
    }
    push(line.slice(piece), next)
    from = next
  }
  return lines
}
