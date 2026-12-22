// DEMO ONLY. Fills the empty database and content repo with the sample pages, through the same push and deploy as
// everything else in the demo, at dates in the past.
import {
  type AccessKind,
  accessLog,
  apiTokens,
  type Db,
  kvCache,
  pageAccess,
  pages,
  pageVersions,
  rateLimits,
  shareLinks,
  usedGrants,
  webhookDeliveries,
} from '@docs-hub/db'
import { hashPassword, PageMetaSchema } from '@docs-hub/shared'
import { hubCommitMessage } from '../content/commit-message.ts'
import { pageJson } from '../content/commit-page.ts'
import type { FakeContentRepo } from '../test/fake-content-repo.ts'
import { SAMPLE_PAGES, SAMPLE_PASSWORD, type SamplePage, type SampleVersion } from './sample-pages.ts'
import { PASSWORD_PEPPER } from './settings.ts'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

/** Earlier visits, as the gate would have logged them; the last one is of a page that was removed since. */
const SAMPLE_VISITS: [minutesAgo: number, slug: string, kind: AccessKind, path: string][] = [
  [12, 'so-tay-nhan-su', 'password', '/'],
  [13, 'so-tay-nhan-su', 'denied', '/__hub/login'],
  [15, 'so-tay-nhan-su', 'denied', '/'],
  [95, 'kiem-tra-may-chu', 'owner', '/'],
  [96, 'kiem-tra-may-chu', 'denied', '/'],
  [26 * 60, 'so-chi-tieu', 'link', '/'],
  [27 * 60, 'so-chi-tieu', 'denied', '/'],
  [31 * 60, 'ke-hoach-quy-toi', 'denied', '/wp-login.php'],
  [3 * 24 * 60, 'so-chi-tieu', 'link', '/'],
  [5 * 24 * 60, 'so-tay-nhan-su', 'password', '/'],
  [5 * 24 * 60 + 40, 'ke-hoach-quy-toi', 'owner', '/'],
  [30 * 24 * 60, 'cong-thuc-nau-an', 'owner', '/m%C3%B3n-canh.html'],
]

/** The time of the hub and of the commits: the present, except while the samples are made. Whole seconds, as in git. */
export interface Clock {
  now(): number
  set(at: number | null): void
}

export function createClock(): Clock {
  let fixed: number | null = null
  return {
    now: () => Math.floor((fixed ?? Date.now()) / 1000) * 1000,
    set(at) {
      fixed = at
    },
  }
}

/** Rows of an earlier run know commits that this process does not have. Sign-ins may stay. */
export async function clearContent(db: Db): Promise<void> {
  await db.batch([
    db.delete(pages),
    db.delete(pageVersions),
    db.delete(pageAccess),
    db.delete(shareLinks),
    db.delete(usedGrants),
    db.delete(rateLimits),
    db.delete(accessLog),
    db.delete(apiTokens),
    db.delete(webhookDeliveries),
    db.delete(kvCache),
  ])
}

function folderOf(page: SamplePage, version: SampleVersion, today: number) {
  const verifiedAt =
    page.verifiedDaysAgo === undefined
      ? undefined
      : new Date(today - page.verifiedDaysAgo * DAY_MS).toISOString().slice(0, 10)
  const meta = PageMetaSchema.parse({ ...page.meta, verifiedAt, ...version.meta })
  const files = Object.fromEntries(Object.entries(version.files).map(([path, file]) => [`site/${path}`, file]))
  return { meta: pageJson(meta), files }
}

export async function seedSamples(options: {
  db: Db
  content: FakeContentRepo
  clock: Clock
  onPush: (commit: string) => Promise<void>
}): Promise<void> {
  const { db, content, clock, onPush } = options
  const today = Date.now()
  const history = SAMPLE_PAGES.flatMap((page) => page.versions.map((version) => ({ page, version })))
  history.sort((a, b) => b.version.daysAgo - a.version.daysAgo)
  for (const { page, version } of history) {
    clock.set(today - version.daysAgo * DAY_MS)
    const message = version.fromHub
      ? hubCommitMessage('publish', page.slug, version.note)
      : `${page.slug}: ${version.note}`
    await onPush(await content.push(message, { [page.slug]: folderOf(page, version, today) }))
  }
  clock.set(null)

  const { hash, salt } = await hashPassword(SAMPLE_PASSWORD, PASSWORD_PEPPER)
  for (const { slug, visibility } of SAMPLE_PAGES) {
    if (!visibility) continue
    const password = visibility === 'password' ? { passwordHash: hash, passwordSalt: salt } : {}
    await db.insert(pageAccess).values({ slug, visibility, ...password })
  }
  await db.insert(accessLog).values(
    SAMPLE_VISITS.map(([minutesAgo, slug, kind, path]) => ({
      slug,
      kind,
      path,
      at: new Date(today - minutesAgo * MINUTE_MS),
    })),
  )
}
