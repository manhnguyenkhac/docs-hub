import { type Db, desc, eq, pages, pageVersions, type VersionSource } from '@docs-hub/db'
import type { CatalogVersionSource, PageVersion, VersionsResponse } from '@docs-hub/shared'
import { commitOrigin } from './commit-message.ts'
import type { PageRepo } from './page-repo.ts'

// The version list (T4.3): GitHub's history of `pages/<slug>` joined with what the hub recorded about deploys.

// The shared contract repeats the enum of @docs-hub/db so the SPA does not import the database package: keep equal.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Expect<T extends true> = T
export type VersionSourceMatchesDb = Expect<Same<CatalogVersionSource, VersionSource>>

/** Records at a commit that is not in the list are looked up on GitHub, newest first, at most this many per request. */
const MAX_LOOKUPS = 10
const MAX_RECORDS = 200

export async function listVersions(db: Db, repo: PageRepo, slug: string, page: number): Promise<VersionsResponse> {
  const [{ commits, hasMore }, [records, known]] = await Promise.all([
    repo.pageCommits(slug, page),
    db.batch([
      db
        .select({
          commit: pageVersions.commitSha,
          source: pageVersions.source,
          deployStatus: pageVersions.deployStatus,
          createdAt: pageVersions.createdAt,
        })
        .from(pageVersions)
        .where(eq(pageVersions.slug, slug))
        .orderBy(desc(pageVersions.id))
        .limit(MAX_RECORDS),
      db.select({ slug: pages.slug }).from(pages).where(eq(pages.slug, slug)),
    ]),
  ])

  // The reconcile and the deploy report record the HEAD they saw, which may be a later commit that left this page
  // alone. The version such a record is about is the last commit at or before it that changed the page. Only the first
  // page asks: the state of old deploys is not worth a GitHub call each.
  const listed = new Set(commits.map((commit) => commit.sha))
  const oldest = Date.parse(commits.at(-1)?.committedAt ?? '')
  const elsewhere = records
    .filter((record) => page === 1 && !listed.has(record.commit) && record.createdAt.getTime() >= oldest)
    .slice(0, MAX_LOOKUPS)
  // The state is an extra: a lookup that fails leaves it out instead of failing the list.
  const found = await Promise.all(elsewhere.map(({ commit }) => repo.lastPageCommit(slug, commit).catch(() => null)))
  const versionOf = new Map(elsewhere.map(({ commit }, index) => [commit, found[index]]))

  const bySha = new Map(records.map((record) => [record.commit, record]))
  const deployStatus = new Map<string, PageVersion['deployStatus']>()
  for (const record of records) {
    const version = versionOf.get(record.commit) ?? record.commit
    // Newest record first: it knows best.
    if (!deployStatus.has(version)) deployStatus.set(version, record.deployStatus)
  }

  const versions = commits.map(({ sha, message, committedAt }, index): PageVersion => {
    const { source, deployedAt } = commitOrigin(slug, message)
    return {
      commit: sha,
      message: message.split('\n', 1)[0] ?? '',
      createdAt: deployedAt === null ? committedAt : new Date(deployedAt).toISOString(),
      source: source ?? bySha.get(sha)?.source ?? 'push',
      deployStatus: deployStatus.get(sha) ?? null,
      // The newest commit of a page that was removed is its removal, not a version.
      current: page === 1 && index === 0 && known.length > 0,
    }
  })
  // Versions imported from Vercel were committed after the version they came before (D-46): order by their own time,
  // with the version the page shows now always first.
  const first = versions[0]?.current ? versions.splice(0, 1) : []
  versions.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return { versions: [...first, ...versions], nextPage: hasMore ? page + 1 : null }
}
