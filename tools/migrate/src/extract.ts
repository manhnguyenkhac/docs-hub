// Finds the files a page needs, so a snapshot of a live site includes manifests, service workers,
// icons and precached assets, not only index.html. Pure functions: no network, no filesystem.

export type ContentKind = 'html' | 'css' | 'js' | 'manifest' | 'ngsw' | 'other'

const ASSET_EXT =
  'js|mjs|cjs|css|json|webmanifest|png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|eot|html?|txt|xml|map|wasm|mp3|mp4|webm|pdf'
const ASSET_PATH = new RegExp(`(["'\`])((?:\\.{0,2}/)?[\\w@$~.\\-/%]+\\.(?:${ASSET_EXT}))\\1`, 'gi')

/** Guesses how to scan a response, from its path and content type. */
export function kindOf(pathname: string, contentType = ''): ContentKind {
  const ct = contentType.toLowerCase()
  if (/ngsw\.json$/.test(pathname)) return 'ngsw'
  if (/\.webmanifest$|manifest\.json$/.test(pathname) || ct.includes('manifest+json')) return 'manifest'
  if (ct.includes('text/html') || /(\/|\.html?)$/.test(pathname)) return 'html'
  if (ct.includes('text/css') || /\.css$/.test(pathname)) return 'css'
  if (ct.includes('javascript') || /\.[cm]?js$/.test(pathname)) return 'js'
  return 'other'
}

/** Raw references (as written in the file) found in a text resource. */
export function extractRefs(kind: ContentKind, text: string): string[] {
  const refs: string[] = []
  const push = (v: string | undefined) => {
    if (v?.trim()) refs.push(v.trim())
  }
  if (kind === 'html') {
    for (const m of text.matchAll(/\b(?:src|href|poster|data-src)\s*=\s*(["'])(.*?)\1/gi)) push(m[2])
    // Unquoted attributes only inside a tag, so JS like `img.src = r.result` is not read as a path.
    for (const m of text.matchAll(/<[a-z][^<>]*?\s(?:src|href)\s*=\s*([^\s>"'`]+)/gi)) push(m[1])
    for (const m of text.matchAll(/\b(?:srcset|imagesrcset)\s*=\s*(["'])(.*?)\1/gi)) {
      for (const candidate of (m[2] ?? '').split(',')) push(candidate.trim().split(/\s+/)[0])
    }
    for (const m of text.matchAll(/\bcontent\s*=\s*(["'])([^"']+\.(?:png|jpe?g|svg|ico|webp))\1/gi)) push(m[2])
  }
  if (kind === 'html' || kind === 'css') {
    // CSS url(): lowercase and not part of an identifier, so `URL.createObjectURL(blob)` is ignored.
    for (const m of text.matchAll(/(?<![\w.$])url\(\s*(["']?)([^"')]+)\1\s*\)/g)) push(m[2])
    for (const m of text.matchAll(/@import\s+(["'])(.*?)\1/gi)) push(m[2])
  }
  if (kind === 'html' || kind === 'css' || kind === 'js') {
    // Absolute URLs anywhere (API calls, CDN scripts): other origins are only recorded as external hosts.
    for (const m of text.matchAll(/\bhttps?:\/\/[^\s"'`<>()\\]+/g)) push(m[0].replace(/[,;.}\]]+$/, ''))
  }
  if (kind === 'html' || kind === 'js') {
    for (const m of text.matchAll(/serviceWorker\s*\.\s*register\(\s*(["'`])(.*?)\1/g)) push(m[2])
    for (const m of text.matchAll(/importScripts\(([^)]*)\)/g)) {
      for (const s of (m[1] ?? '').matchAll(/(["'`])(.*?)\1/g)) push(s[2])
    }
    for (const m of text.matchAll(ASSET_PATH)) push(m[2])
  }
  if (kind === 'manifest') {
    try {
      const manifest = JSON.parse(text) as Record<string, unknown>
      const icons = (list: unknown) => (Array.isArray(list) ? list : []).map((i) => (i as { src?: string }).src)
      for (const src of icons(manifest.icons)) push(src)
      for (const src of icons(manifest.screenshots)) push(src)
      for (const shortcut of Array.isArray(manifest.shortcuts) ? manifest.shortcuts : []) {
        for (const src of icons((shortcut as { icons?: unknown }).icons)) push(src)
      }
      if (typeof manifest.start_url === 'string') push(manifest.start_url)
    } catch {
      // Not valid JSON: nothing to follow.
    }
  }
  if (kind === 'ngsw') {
    try {
      const ngsw = JSON.parse(text) as { hashTable?: Record<string, string>; assetGroups?: { urls?: string[] }[] }
      for (const url of Object.keys(ngsw.hashTable ?? {})) push(url)
      for (const group of ngsw.assetGroups ?? []) for (const url of group.urls ?? []) push(url)
    } catch {
      // Not valid JSON: nothing to follow.
    }
  }
  return refs
}

/** Same-origin pathname for a reference (query and hash dropped), or null for other origins and non-file schemes. */
export function sameOriginPath(ref: string, base: URL): string | null {
  if (/^(data|blob|javascript|mailto|tel|about):/i.test(ref) || ref.startsWith('#')) return null
  let url: URL
  try {
    url = new URL(ref, base)
  } catch {
    return null
  }
  if (url.origin !== base.origin) return null
  return url.pathname
}

/** Host of a reference that points to another origin over http(s), or null. */
export function externalHost(ref: string, base: URL): string | null {
  try {
    const url = new URL(ref, base)
    return /^https?:$/.test(url.protocol) && url.origin !== base.origin ? url.host : null
  } catch {
    return null
  }
}

/** Maps a URL pathname to a relative file path inside the snapshot ("/" → "index.html"); null if unsafe. */
export function pathToFile(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const withIndex = decoded.endsWith('/') ? `${decoded}index.html` : decoded
  const parts = withIndex.split('/').filter(Boolean)
  const unsafe = (p: string) =>
    p === '..' ||
    p === '.' ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    /[\\:*?"<>|\u0000-\u001f]/.test(p) ||
    /[. ]$/.test(p) || // Windows strips trailing dots and spaces
    /^(con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]|conin\$|conout\$)(\.|$)/i.test(p) || // reserved device names on Windows
    /^(\.git|git~\d+)$/i.test(p) // would turn the folder into a nested repository in the content repo
  if (parts.length === 0 || parts.some(unsafe)) return null
  return parts.join('/')
}

/** True for a server endpoint path (`/api`, `/api/…`), however it is spelled: `/API/x`, `//api/x`, `/%61pi/x`. */
export function isApiPath(pathname: string): boolean {
  // Decode each %XX on its own: a malformed escape later in the path must not hide an encoded /api prefix.
  const decoded = pathname.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )
  return /^\/+api(\/|$)/i.test(decoded)
}
