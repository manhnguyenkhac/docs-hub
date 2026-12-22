// A small local check before publishing, for the publish screen, the CLI and the MCP server: does the content look like
// it carries secrets or internal addresses? Patterns have fixed prefixes, so ordinary text does not match.

export interface ScanFinding {
  /** `not_scanned`: nobody looked into the file, so nothing is known about it. */
  kind: 'private_key' | 'token' | 'private_ip' | 'not_scanned'
  path: string
  /** Addresses found, for `private_ip` only: a secret is never shown again. */
  samples: string[]
}

const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ ){0,2}PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d/
/** The first line of a PEM file in base64, as in a kubeconfig; a certificate starts with the same characters. */
const BASE64_PEM = /LS0tLS1CRUdJTi[A-Za-z0-9+/]{38}/g
// No match inside a longer run of base64 (inlined images). Every repeat has an end: V8 throws when it follows an
// open-ended one over some 16 million characters. A token of a fixed length must end there; one of a variable length
// may go on past the end of its repeat, so nothing is checked after it.
const FIXED_TOKENS = ['dhp_[A-Za-z0-9_-]{43}', 'AKIA[0-9A-Z]{16}', 'AIza[0-9A-Za-z_-]{35}']
const VARIABLE_TOKENS = [
  'gh[pousr]_[A-Za-z0-9]{36,255}',
  'github_pat_[A-Za-z0-9_]{50,255}',
  'xox[abprs]-[0-9A-Za-z-]{20,255}',
  'sk-[A-Za-z0-9_-]{32,255}',
  'glpat-[0-9A-Za-z_-]{20,255}',
]
const TOKEN = new RegExp(
  `(?<![A-Za-z0-9+/_-])(?:(?:${FIXED_TOKENS.join('|')})(?![A-Za-z0-9+/])|${VARIABLE_TOKENS.join('|')})`,
)
// A dot behind an address ends the sentence unless a digit follows.
const ADDRESS = /(?<![\w.-])\d{1,3}(?:\.\d{1,3}){3}(?!\w|\.\d)/g
const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)'
const PRIVATE_IP = new RegExp(`^(?:10\\.${OCTET}|192\\.168|172\\.(?:1[6-9]|2\\d|3[01]))\\.${OCTET}\\.${OCTET}$`)
const MAX_SAMPLES = 3

const MEDIA = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp[34]|webm|mov|wav|ogg)$/i
/** Files with text that is not readable as it is. Others of that sort are noticed by their content. */
const PACKED = /\.(?:pdf|zip|gz|7z|rar|docx?|xlsx?|pptx?|wasm)$/i

/** How much of a file with the name of an image, font or media file is read to tell whether it is text. */
const PEEK_BYTES = 1024

/**
 * Looks into one file. `read(bytes)` may return just the first `bytes` bytes; it is not called when the name says that
 * there is no use. Never rejects: what could not be looked into is a finding too, except for a real image, font or
 * media file, which is never mentioned. `isText`: the content was given as text, whatever the name says.
 */
export async function scanFile(
  path: string,
  read: (bytes?: number) => Promise<Uint8Array>,
  isText = false,
): Promise<ScanFinding[]> {
  const notScanned: ScanFinding = { kind: 'not_scanned', path, samples: [] }
  if (!isText && PACKED.test(path)) return [notScanned]
  const media = !isText && MEDIA.test(path)
  try {
    let bytes: Uint8Array
    if (media) {
      // A key renamed to look like a picture is text; real pictures are not.
      const start = await read(PEEK_BYTES)
      if (!isUtf8Text(start.subarray(0, PEEK_BYTES))) return []
      bytes = start.byteLength === PEEK_BYTES ? await read() : start
    } else {
      bytes = await read()
    }
    const text = new TextDecoder(encodingOf(bytes)).decode(bytes)
    const findings = scanText(path, text)
    return text.includes('\0') ? [...findings, notScanned] : findings
  } catch {
    return media ? [] : [notScanned]
  }
}

/** Images, fonts and media have NUL bytes or bytes that are no UTF-8 near their start. */
function isUtf8Text(start: Uint8Array): boolean {
  if (start.includes(0)) return false
  try {
    // `stream`: the last character may be cut off.
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(start, { stream: true })
    return true
  } catch {
    return false
  }
}

/** Windows tools write UTF-16, always with this mark; without it the text is full of NUL characters. */
function encodingOf([first, second]: Uint8Array): string {
  if (first === 0xff && second === 0xfe) return 'utf-16le'
  return first === 0xfe && second === 0xff ? 'utf-16be' : 'utf-8'
}

export function scanText(path: string, text: string): ScanFinding[] {
  const findings: ScanFinding[] = []
  if (hasPrivateKey(text)) findings.push({ kind: 'private_key', path, samples: [] })
  if (TOKEN.test(text)) findings.push({ kind: 'token', path, samples: [] })
  const samples = privateAddresses(text)
  if (samples.length > 0) findings.push({ kind: 'private_ip', path, samples })
  return findings
}

function hasPrivateKey(text: string): boolean {
  if (PRIVATE_KEY.test(text)) return true
  for (const [line] of text.matchAll(BASE64_PEM)) if (PRIVATE_KEY.test(atob(line))) return true
  return false
}

/** The first few different private addresses. */
function privateAddresses(text: string): string[] {
  const found = new Set<string>()
  let listEnd = -1
  for (const { 0: address, index } of text.matchAll(ADDRESS)) {
    // In an SVG path a coordinate can look like an address; it then follows a number and a comma (or a minus sign,
    // which the pattern excludes). A comma after another whole address is a list.
    if (listEnd !== index - 1 && /\d,$/.test(text.slice(Math.max(index - 2, 0), index))) continue
    listEnd = index + address.length
    if (PRIVATE_IP.test(address)) found.add(address)
    if (found.size === MAX_SAMPLES) break
  }
  return [...found]
}

/** The finding in Vietnamese. The text of a key or token is never repeated. */
export function scanFindingMessage({ kind, path, samples }: ScanFinding): string {
  switch (kind) {
    case 'private_key':
      return `"${path}" có khoá riêng (private key).`
    case 'token':
      return `"${path}" có chuỗi giống token hoặc khoá API.`
    case 'private_ip':
      return `"${path}" có địa chỉ IP nội bộ: ${samples.join(', ')}.`
    case 'not_scanned':
      return `"${path}" chưa được kiểm tra nội dung vì không đọc được như văn bản.`
  }
}
