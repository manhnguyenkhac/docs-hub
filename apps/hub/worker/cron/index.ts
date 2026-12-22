import { createDb, type Db } from '@docs-hub/db'
import { type BackupRepo, BackupRepoError, createGitHubBackupRepo, parseBackupRepoEnv } from '../backup/backup-repo.ts'
import { runBackup } from '../backup/run.ts'
import { ContentRepoError } from '../catalog/content-repo.ts'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { GitHubApiError, GitHubAppConfigError } from '../github/errors.ts'
import { getGitHubApp } from '../github/index.ts'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'
import { defaultWebhookDeps, type WebhookDeps } from '../routes/github-webhook.ts'
import { purgeExpired } from './purge.ts'

// The crons of wrangler.jsonc `triggers.crons` (docs/ARCHITECTURE.md §4.4, §4.8). A run has the 10 ms CPU of a request,
// so every step does a bounded amount of work and leaves the rest to later runs.

/** The cron reads the content repo exactly as the webhook does; tests pass fake repos and a clock. */
export interface CronDeps extends WebhookDeps {
  /** Throws GitHubAppConfigError when the App or the backup repo is not configured. */
  backupRepo(env: Env, db: Db): BackupRepo
}

const defaultCronDeps: CronDeps = {
  ...defaultWebhookDeps,
  backupRepo: (env, db) => createGitHubBackupRepo(getGitHubApp(env, createD1KvCache(db)), parseBackupRepoEnv(env)),
}

/** Which trigger started the run, and for when. */
export type CronEvent = Pick<ScheduledController, 'cron' | 'scheduledTime'>

interface CronContext {
  env: Env
  db: Db
  deps: CronDeps
  scheduledTime: number
}

interface CronStep {
  name: string
  run(context: CronContext): Promise<void>
}

/** Run in this order, each on its own: a step that fails never stops the next one. */
const CATALOG_STEPS: CronStep[] = [
  {
    // Makes up for lost or refused webhooks and finishes pages over the per-run limit (D-48).
    name: 'reconcile',
    async run({ env, db, deps }) {
      const result = await reconcileCatalog({ db, repo: deps.contentRepo(env, db), now: deps.now })
      if (result.upToDate) return
      const { commit, updated, removed, remaining } = result
      console.log(
        `Cron reconcile at ${commit.slice(0, 7)}: ${updated.length} updated, ${removed.length} removed, ${remaining} left`,
      )
    },
  },
  { name: 'purge', run: ({ db, deps }) => purgeExpired(db, deps.now()) },
]

const BACKUP_STEPS: CronStep[] = [
  {
    name: 'backup',
    async run({ env, db, deps, scheduledTime }) {
      const done = await runBackup(db, deps.backupRepo(env, db), scheduledTime, deps.now())
      if (done) console.log(`Cron backup: ${done}`)
    },
  },
]

/**
 * The steps of each trigger, by its expression in wrangler.jsonc (index.test.ts compares the two). The backup has a
 * trigger of its own: one chunk takes most of a run's CPU, and 288 runs a day copy the largest snapshot in 7 hours.
 */
export const CRON_STEPS: Record<string, CronStep[]> = {
  '*/15 * * * *': CATALOG_STEPS,
  '*/5 * * * *': BACKUP_STEPS,
}

/** What the log may say: our own errors name an endpoint and a status; a D1 error's message can carry parameters. */
function describe(error: unknown): string {
  const own = [GitHubApiError, ContentRepoError, BackupRepoError]
  if (error instanceof Error && own.some((type) => error instanceof type)) return error.message
  return error instanceof Error ? error.name : 'unknown error'
}

/**
 * Runs every step of the trigger, then throws when one failed, so Cloudflare lists the run as failed. So does a trigger
 * without steps: an expression changed only in wrangler.jsonc must not stop the work unnoticed. A hub whose GitHub App
 * or backup repo is not configured yet is not a failure: the step is skipped with a warning.
 */
export async function runCron(event: CronEvent, env: Env, deps: CronDeps = defaultCronDeps): Promise<void> {
  const steps = CRON_STEPS[event.cron]
  if (!steps) throw new Error(`No cron steps for "${event.cron}"`)
  const context: CronContext = { env, db: createDb(env.DB), deps, scheduledTime: event.scheduledTime }
  const failed: string[] = []
  for (const step of steps) {
    try {
      await step.run(context)
    } catch (error) {
      if (error instanceof GitHubAppConfigError) {
        console.warn(`Cron ${step.name} skipped: ${error.message}`)
        continue
      }
      console.error(`Cron ${step.name} failed: ${describe(error)}`)
      failed.push(step.name)
    }
  }
  if (failed.length > 0) throw new Error(`Cron steps failed: ${failed.join(', ')}`)
}
