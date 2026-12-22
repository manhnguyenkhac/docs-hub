// A small local check before publishing, for the publish screen, the CLI and the MCP server: does the content look like
// it carries secrets or internal addresses? Patterns have fixed prefixes, so ordinary text does not match.

export interface ScanFinding {
  kind: 'private_key' | 'token' | 'private_ip'
  path: string
  /** Addresses found, for `private_ip` only: a secret is never shown again. */
  samples: string[]
}

const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ ){0,2}PRIVATE KEY-----/
// No match inside a longer run of base64 (inlined images).
const TOKEN = new RegExp(
  `(?<![A-Za-z0-9+/_-])(?:${[
    'gh[pousr]_[A-Za-z0-9]{36,}',
    'github_pat_[A-Za-z0-9_]{50,}',
    'AKIA[0-9A-Z]{16}',
    'AIza[0-9A-Za-z_-]{35}',
    'xox[abprs]-[0-9A-Za-z-]{20,}',
    'sk-[A-Za-z0-9_-]{32,}',
    'glpat-[0-9A-Za-z_-]{20,}',
  ].join('|')})(?![A-Za-z0-9+/])`,
)
const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)'
const QUAD = '\\d{1,3}(?:\\.\\d{1,3}){3}'
// In an SVG path a coordinate can look like an address; it then follows a minus sign, or a number and a comma. A comma
// after another whole address is a list; looking back at 50 addresses at most keeps the time of a long list linear. A dot
// behind ends the sentence unless a digit follows.
const PRIVATE_IP = new RegExp(
  `(?=1)(?<![\\w.-])(?:(?<!\\d,)|(?<=(?<![\\w.,-])${QUAD}(?:,${QUAD}){0,50},))` +
    `(?:10\\.${OCTET}|192\\.168|172\\.(?:1[6-9]|2\\d|3[01]))\\.${OCTET}\\.${OCTET}(?!\\w|\\.\\d)`,
  'g',
)
const MAX_SAMPLES = 3

const BINARY =
  /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp[34]|webm|mov|wav|ogg|pdf|zip|gz|7z|rar|docx?|xlsx?|pptx?|wasm)$/i

export function isScannable(path: string): boolean {
  return !BINARY.test(path)
}

export function scanText(path: string, text: string): ScanFinding[] {
  const findings: ScanFinding[] = []
  if (PRIVATE_KEY.test(text)) findings.push({ kind: 'private_key', path, samples: [] })
  if (TOKEN.test(text)) findings.push({ kind: 'token', path, samples: [] })
  const addresses = new Set<string>()
  for (const [address] of text.matchAll(PRIVATE_IP)) {
    addresses.add(address)
    if (addresses.size === MAX_SAMPLES) break
  }
  if (addresses.size > 0) findings.push({ kind: 'private_ip', path, samples: [...addresses] })
  return findings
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
  }
}
