// Deploy-time injection of the data sync script into page HTML (docs/ARCHITECTURE.md §4.3, D-14, D-21, D-42).
// Works on raw bytes only: page bytes are kept exactly (D-40), whatever their encoding, and a scan of the
// document prologue is enough to find where <head> starts, so no HTML parser is needed.
import { type PageMeta, SYNC_SCRIPT_FILE, syncExcludeAttribute } from '@docs-hub/shared'

/** The script tag for a page, with `syncExclude` of its page.json; ASCII whatever that contains. */
export const syncScriptTag = (exclude?: PageMeta['syncExclude']) =>
  `<script src="/${SYNC_SCRIPT_FILE}"${syncExcludeAttribute(exclude)}></script>`

export const SYNC_SCRIPT_TAG = syncScriptTag()

/** The file is UTF-16 or UTF-32: the ASCII tag cannot be inserted without breaking it. */
export class UnsupportedEncodingError extends Error {
  constructor() {
    super('HTML file is UTF-16 or UTF-32; only ASCII-compatible encodings are supported')
    this.name = 'UnsupportedEncodingError'
  }
}

const LT = 0x3c
const GT = 0x3e
const SLASH = 0x2f
const DOUBLE_QUOTE = 0x22
const SINGLE_QUOTE = 0x27

function isWhitespace(byte: number | undefined): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d
}

/** Case-insensitive match of a lowercase ASCII `word` at `at`. */
function startsWith(bytes: Buffer, at: number, word: string): boolean {
  if (at + word.length > bytes.length) return false
  for (let k = 0; k < word.length; k++) {
    const byte = bytes[at + k] as number
    const lower = byte >= 0x41 && byte <= 0x5a ? byte | 0x20 : byte
    if (lower !== word.charCodeAt(k)) return false
  }
  return true
}

/** `<name` at `at` followed by whitespace, `/` or `>` (so `<head` never matches `<header>`). */
function startsTag(bytes: Buffer, at: number, name: string): boolean {
  if (!startsWith(bytes, at, `<${name}`)) return false
  const next = bytes[at + name.length + 1]
  return isWhitespace(next) || next === SLASH || next === GT
}

/** Index just after the `>` that closes the tag whose attributes start at `from`, ignoring `>` in quotes. */
function tagEnd(bytes: Buffer, from: number): number {
  let quote = 0
  for (let k = from; k < bytes.length; k++) {
    const byte = bytes[k]
    if (quote !== 0) {
      if (byte === quote) quote = 0
    } else if (byte === DOUBLE_QUOTE || byte === SINGLE_QUOTE) {
      quote = byte
    } else if (byte === GT) {
      return k + 1
    }
  }
  return -1
}

/**
 * Where the sync tag goes: just after `<head …>`. Without a `<head>` tag, after a UTF-8 BOM, the doctype,
 * comments, processing instructions and the `<html …>` tag, never before the doctype (that would switch
 * the page to quirks mode). Anything else, or an unterminated construct, ends the scan.
 */
function insertionPoint(bytes: Buffer): number {
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  for (;;) {
    while (isWhitespace(bytes[i])) i++
    if (bytes[i] !== LT) return i
    let end: number
    if (startsWith(bytes, i, '<!--')) {
      // From i + 2 so the HTML5 empty comments `<!-->` and `<!--->` end at their own `>`.
      end = bytes.indexOf('-->', i + 2, 'latin1')
      if (end === -1) return i
      i = end + 3
    } else if (startsWith(bytes, i, '<!doctype') || startsWith(bytes, i, '<?')) {
      end = bytes.indexOf(GT, i)
      if (end === -1) return i
      i = end + 1
    } else if (startsTag(bytes, i, 'html')) {
      end = tagEnd(bytes, i + 5)
      if (end === -1) return i
      i = end
    } else if (startsTag(bytes, i, 'head')) {
      end = tagEnd(bytes, i + 5)
      return end === -1 ? i : end
    } else {
      return i
    }
  }
}

/** Bytes needed by isUnsupportedEncoding: callers may pass only this prefix of a file. */
export const ENCODING_PREFIX_LENGTH = 4

/** True for a UTF-16/UTF-32 file (a UTF-16 BOM, or a NUL in the first 4 bytes). */
export function isUnsupportedEncoding(prefix: Uint8Array): boolean {
  const first = prefix[0]
  const second = prefix[1]
  return (
    (first === 0xff && second === 0xfe) ||
    (first === 0xfe && second === 0xff) ||
    prefix.subarray(0, ENCODING_PREFIX_LENGTH).includes(0x00)
  )
}

/**
 * Returns `html` with `tag` (from syncScriptTag) inserted first in the document head.
 * Every other byte is kept. Idempotent: a file that already has the tag there is returned unchanged.
 * Throws UnsupportedEncodingError for UTF-16/UTF-32 files.
 */
export function injectSyncScript(html: Uint8Array, tag = SYNC_SCRIPT_TAG): Uint8Array {
  const bytes = Buffer.from(html.buffer, html.byteOffset, html.byteLength)
  if (isUnsupportedEncoding(bytes)) throw new UnsupportedEncodingError()
  const tagBytes = Buffer.from(tag, 'latin1')
  const at = insertionPoint(bytes)
  if (bytes.subarray(at, at + tagBytes.length).equals(tagBytes)) return html
  return Buffer.concat([bytes.subarray(0, at), tagBytes, bytes.subarray(at)])
}
