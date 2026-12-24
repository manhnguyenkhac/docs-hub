import type { PageVersion, VersionsResponse } from '@docs-hub/shared'

/**
 * The loaded versions, newest first. A version made between two requests moves the others down, so a commit can be in
 * two pages: it is kept once.
 */
export function flattenVersions(pages: VersionsResponse[]): PageVersion[] {
  const seen = new Set<string>()
  return pages
    .flatMap((page) => page.versions)
    .filter(({ commit }) => {
      if (seen.has(commit)) return false
      seen.add(commit)
      return true
    })
}

/** The version before `commit`; undefined when it is the last one loaded or not loaded at all. */
export function previousVersion(versions: PageVersion[], commit: string): PageVersion | undefined {
  const index = versions.findIndex((version) => version.commit === commit)
  return index === -1 ? undefined : versions[index + 1]
}

const NEWEST_SHOWN = 5

/** How many versions a folded history shows: the newest ones, down to the oldest whose commit is in `keep`. */
export function newestCount(versions: PageVersion[], keep: unknown[]): number {
  const lastKept = versions.findLastIndex(({ commit }) => keep.includes(commit))
  return Math.min(versions.length, Math.max(NEWEST_SHOWN, lastKept + 1))
}

/** What became of the deploy of one version. */
export type DeployState = 'waiting' | 'live' | 'failed' | 'replaced'

/** A newer version that is live makes an older one history, whatever its own deploy says. */
export function deployState(versions: PageVersion[], commit: string): DeployState {
  const index = versions.findIndex((version) => version.commit === commit)
  // GitHub can take a moment to list a commit it has just made.
  if (index === -1) return 'waiting'
  if (versions.slice(0, index).some((version) => version.deployStatus === 'live')) return 'replaced'
  const status = versions[index]?.deployStatus
  return status === 'live' || status === 'failed' ? status : 'waiting'
}

/** A version this young without a deploy record: GitHub's push event is still on its way to the hub. */
const RECORD_WAIT_MS = 5 * 60_000

/** The commits whose deploy state may still change; `made` is one the screen has just made. */
export function unsettledCommits(versions: PageVersion[], now: number, made?: string): string[] {
  const commits = versions
    .filter(
      (version, index) =>
        version.deployStatus === 'pending' ||
        (index === 0 && version.deployStatus === null && now - Date.parse(version.createdAt) < RECORD_WAIT_MS),
    )
    .map((version) => version.commit)
  const missed = made !== undefined && !commits.includes(made) && deployState(versions, made) === 'waiting'
  return missed ? [made, ...commits] : commits
}
