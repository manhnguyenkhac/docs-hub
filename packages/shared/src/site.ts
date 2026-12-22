// Contract of a page deploy bundle and the rules for `pages/<slug>/site/` (docs/ARCHITECTURE.md §3, §4.3).
// No imports: this file is loaded by plain Node (prepare-site) through type stripping.

/** Root folder reserved for the hub inside every deployed page. */
export const HUB_DIR = '__hub'

/** Written by prepare-site; the gate takes the page slug from it (docs/ARCHITECTURE.md §4.5). */
export const PAGE_INFO_FILE = `${HUB_DIR}/page.json`

/** The data sync script (T5.1), shipped only when page.json has `sync: true`. */
export const SYNC_SCRIPT_FILE = `${HUB_DIR}/sync.js`

/**
 * Names that must not exist at the root of `site/`, compared in any letter case
 * (facts read in wrangler 4.171.0, D-42):
 * - `__hub`: the hub's own namespace (`/__hub/page.json`, `/__hub/sync.js`, gate endpoints).
 * - `_worker.js`: an advanced-mode worker replaces every gate Function, so the gate would not run.
 * - `_routes.json`: replaces the generated routes, so paths could skip the gate middleware.
 * - `_redirects`: applied before static files, so a rule could hide or replace `/__hub/page.json`.
 * - `functions`: silently dropped by the upload, so the page would not get what it expects.
 * `_headers` stays allowed: the gate (T3.2) must override the headers it owns (Cache-Control,
 * X-Robots-Tag, Referrer-Policy, X-Content-Type-Options), add `frame-ancestors` without replacing the
 * page's own CSP, and strip asset `Set-Cookie` and `Access-Control-Allow-*` on non-public pages.
 */
export const RESERVED_SITE_NAMES = ['__hub', '_worker.js', '_routes.json', '_redirects', 'functions'] as const

const reservedLowerCase: ReadonlySet<string> = new Set(RESERVED_SITE_NAMES)

/** True when `name` (an entry at the root of `site/`) is reserved, in any letter case. */
export function isReservedSiteName(name: string): boolean {
  return reservedLowerCase.has(name.toLowerCase())
}

/**
 * Well-known secret files (any folder level, any letter case). wrangler uploads dotfiles, so a page
 * zipped from a build folder could otherwise publish credentials. The key and certificate stores are
 * matched by extension, which also refuses the rare harmless one (a public `.pem`, a Keynote `.key`).
 */
const SECRET_FILE_NAME =
  /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pgpass|\.git-credentials|\.dev\.vars|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|ppk|pfx|p12))$/i

/** True when `name` (one path segment of `site/`) looks like a credentials file. */
export function isSecretSiteName(name: string): boolean {
  return SECRET_FILE_NAME.test(name)
}

const PUBLIC_DOT_NAMES: ReadonlySet<string> = new Set(['.well-known', '.nojekyll'])

/**
 * True when `name` (one path segment of `site/`) is a dot name that web pages do not use: editor settings, caches and
 * other parts of a project folder. Such a name is no error for a deploy; the CLI and the MCP server, which take whole
 * folders, refuse it.
 */
export function isHiddenSiteName(name: string): boolean {
  return name.startsWith('.') && !PUBLIC_DOT_NAMES.has(name)
}

// Backslash (a path separator in browsers), C0 controls and DEL.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
const UNSAFE_SEGMENT_CHARACTER = /[\\\u0000-\u001f\u007f]/

/**
 * True when `name` (one path segment of `site/`) is not a portable URL path segment: it contains a
 * backslash or a control character, or ends with a dot or a space (Windows drops those).
 */
export function isUnsafeSiteSegment(name: string): boolean {
  return UNSAFE_SEGMENT_CHARACTER.test(name) || name.endsWith('.') || name.endsWith(' ')
}

/** A full Git commit SHA-1, as written to `/__hub/page.json`. */
export const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/

/** Content of `/__hub/page.json`. */
export interface PageInfo {
  slug: string
  commit: string
}
