import type { CatalogDeployStatus } from './catalog.ts'
import { DEPLOY_LABELS } from './labels.ts'
import type { PageVersion } from './versions.ts'

// What a version is called and what state it is in, in Vietnamese, for the hub's screens, the CLI and the MCP server.

/** What the hub does to a page with a commit; also the prefix of its commit messages: `publish(<slug>): <text>`. */
export type HubAction = 'publish' | 'meta' | 'restore'

export const HUB_ACTION_LABELS: Record<HubAction, string> = {
  publish: 'Đăng từ hub',
  // Archiving a page changes its page.json too.
  meta: 'Sửa thông tin',
  restore: 'Khôi phục',
}

const HUB_SUBJECT = /^(publish|meta|restore)\(([a-z0-9-]+)\): ([^\n]*)/

/** The parts of a commit message of the hub, or null for any other message. `text` is what stands on the first line. */
export function parseHubMessage(message: string): { action: HubAction; slug: string; text: string } | null {
  const [, action, slug, text] = HUB_SUBJECT.exec(message) ?? []
  return action && slug !== undefined && text !== undefined ? { action: action as HubAction, slug, text } : null
}

/** What a version built by an app repository is called: its note, if any, and the short SHA of the app's commit. */
export function appBuildText(appCommit: string, note?: string): string {
  const commit = `commit ${appCommit.slice(0, 7)}`
  return note ? `${note} (${commit})` : `Build từ ${commit}`
}

export interface VersionText {
  /** What the hub did; null when the message was written by someone else. */
  action: HubAction | null
  /** The message without the prefix of the hub; empty when there is none. */
  title: string
  /** The same for a place that shows nothing else about what was done. */
  name: string
}

/** The words for the message of one version of `slug`. A message that the hub did not write stays as it is. */
export function versionText(slug: string, { message }: Pick<PageVersion, 'message'>): VersionText {
  const parsed = parseHubMessage(message)
  if (parsed?.slug !== slug) return { action: null, title: message, name: message }
  const { action, text } = parsed
  if (action === 'publish') return { action, title: text, name: text }
  // The hub writes `về bản <commit>` here: on its own that is not a sentence.
  if (action === 'restore') {
    const title = `${HUB_ACTION_LABELS.restore} ${text}`.trim()
    return { action, title, name: title }
  }
  return { action, title: text, name: text ? `${HUB_ACTION_LABELS.meta}: ${text}` : HUB_ACTION_LABELS.meta }
}

/** Label of a version that visitors got before a newer one took its place. */
export const PAST_DEPLOY_LABEL = 'Đã từng chạy'

/** `running`: whether this is the version visitors get now (see runningCommit). */
export function versionDeployLabel(status: CatalogDeployStatus, running: boolean): string {
  return status === 'live' && !running ? PAST_DEPLOY_LABEL : DEPLOY_LABELS[status]
}

/**
 * The commit visitors get now: the newest version whose deploy went live. A pending or failed deploy leaves the version
 * before it running. Null when that is not known: a newer version has no deploy record, so it may have replaced it.
 * Needs the versions from the newest on, so the first page of the list.
 */
export function runningCommit(versions: readonly PageVersion[]): string | null {
  const latestKnown = versions.find(
    (version) => version.deployStatus !== 'pending' && version.deployStatus !== 'failed',
  )
  return latestKnown?.deployStatus === 'live' ? latestKnown.commit : null
}
