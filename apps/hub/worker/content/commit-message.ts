import type { VersionSource } from '@docs-hub/db'
import { type HubAction, parseHubMessage, SOURCE_TRAILER } from '@docs-hub/shared'

// Messages of the commits the hub makes in docs-hub-content, and what a commit message says about where a version came
// from. The source is read back from the trailer, so it survives a lost D1 write and a re-created database.

/** GitHub Actions skips the deploy of a push whose message contains one of these, wherever it is. */
const SKIP_CI = /\[(skip ci|ci skip|no ci|skip actions|actions skip)\]/gi
// Everything that can end a line or a paragraph in some reader: control characters and Unicode line separators.
const LINE_BREAKERS = /[\p{Cc}\u2028\u2029]+/gu

/**
 * `publish(<slug>): <text>` and the source trailer; parseHubMessage of @docs-hub/shared reads the first line back.
 * `text` is user input: it stays on that line whatever it is. `appCommit`, a full SHA (checked by the contract), makes
 * it the version of an app build.
 */
export function hubCommitMessage(action: HubAction, slug: string, text: string, appCommit?: string): string {
  const line = text.replace(LINE_BREAKERS, ' ').replace(SKIP_CI, '($1)').trim()
  const origin = appCommit === undefined ? 'hub' : `app-build\nApp-Commit: ${appCommit}`
  return `${action}(${slug}): ${line}\n\n${SOURCE_TRAILER}: ${origin}\n`
}

/** The `Key: value` lines of the last paragraph (a message of one paragraph has no trailers). */
function trailers(message: string): Map<string, string> {
  const paragraphs = message.trim().split(/\n\s*\n/)
  const found = new Map<string, string>()
  if (paragraphs.length < 2) return found
  for (const line of paragraphs.at(-1)?.split('\n') ?? []) {
    const [, key, value] = /^([A-Za-z0-9-]+): *(.+)$/.exec(line.trim()) ?? []
    if (key && value) found.set(key.toLowerCase(), value)
  }
  return found
}

/** Whose version a commit made by the hub is; null for any other commit. */
function hubSource(message: string): 'hub' | 'app-build' | null {
  const source = trailers(message).get(SOURCE_TRAILER.toLowerCase())
  return source === 'hub' || source === 'app-build' ? source : null
}

/** The page a commit made by the hub changed (a hub commit changes one page only), or null for any other commit. */
export function hubCommitSlug(message: string): string | null {
  const slug = parseHubMessage(message)?.slug
  return slug && hubSource(message) ? slug : null
}

export interface CommitOrigin {
  /** null when the message does not say: a push from a computer. */
  source: VersionSource | null
  /** When the content was first deployed, for versions imported from Vercel (D-46); epoch ms. */
  deployedAt: number | null
}

/** What the trailers say about one commit of `slug`. */
export function commitOrigin(slug: string, message: string): CommitOrigin {
  if (hubCommitSlug(message) === slug) return { source: hubSource(message), deployedAt: null }
  const found = trailers(message)
  if (!found.has('vercel-deployment')) return { source: null, deployedAt: null }
  const deployedAt = Date.parse(found.get('deployed-at') ?? '')
  return { source: 'import', deployedAt: Number.isNaN(deployedAt) ? null : deployedAt }
}
