import type { Db } from '@docs-hub/db'
import type { DeployReport } from '@docs-hub/shared'

// Stores the result of one page deploy on the version it belongs to (T3.6). The deploy workflow and the push webhook
// start from the same push and either can finish first, and the version may be recorded under another commit than the
// deployed one: the reconcile names it after HEAD at the moment it runs. So the version is, in this order:
//   1. the one of the deployed commit;
//   2. the page's current version, when it holds the same content (tree SHA);
//   3. a new one, when the reconcile has not seen this content yet. It keeps that row later (catalog/reconcile.ts).
// An older version with the same tree is never a match: it is either another deploy (content restored later) or the
// late report of an old one, and neither may change what the hub says about the other.

const OF_COMMIT = 'SELECT id FROM page_versions WHERE slug = ?1 AND commit_sha = ?2'
const CURRENT_WITH_TREE = `SELECT v.id FROM pages p JOIN page_versions v ON v.id = p.current_version_id
  WHERE p.slug = ?1 AND v.tree_sha = ?3`

/** Both statements run in one batch, so a webhook handled at the same moment is either fully before or fully after. */
export async function recordDeploy(db: Db, report: DeployReport): Promise<void> {
  const d1 = db.$client
  const values = [
    report.slug,
    report.commit,
    report.tree,
    report.status,
    report.deploymentId ?? null,
    report.url ?? null,
  ]
  await d1.batch([
    // First, so it never touches the row the next statement adds. A failed deploy of another commit with the same
    // content leaves a live version alone: the page still serves that content.
    d1
      .prepare(
        `UPDATE page_versions SET deploy_status = ?4, deployment_id = ?5, deploy_url = ?6
          WHERE id = coalesce((${OF_COMMIT}), (${CURRENT_WITH_TREE}))
            AND NOT (commit_sha <> ?2 AND deploy_status = 'live' AND ?4 = 'failed')`,
      )
      .bind(...values),
    d1
      .prepare(
        `INSERT INTO page_versions (slug, commit_sha, tree_sha, source, deploy_status, deployment_id, deploy_url)
          SELECT ?1, ?2, ?3, 'push', ?4, ?5, ?6
          WHERE NOT EXISTS (${OF_COMMIT}) AND NOT EXISTS (${CURRENT_WITH_TREE})`,
      )
      .bind(...values),
  ])
}
