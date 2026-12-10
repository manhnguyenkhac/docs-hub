import { createDb, type Db, eq, type WebhookDeliveryStatus, webhookDeliveries } from '@docs-hub/db'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import {
  type ContentRepo,
  ContentRepoError,
  createGitHubContentRepo,
  parseContentRepoEnv,
} from '../catalog/content-repo.ts'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { GitHubApiError, GitHubAppConfigError } from '../github/errors.ts'
import { getGitHubApp } from '../github/index.ts'
import { MAX_WEBHOOK_BYTES, parseWebhookSecret, verifyWebhookSignature } from '../github/webhook.ts'
import { apiError } from '../lib/api-error.ts'
import { createD1KvCache } from '../lib/kv-cache-d1.ts'
import { readBytesCapped } from '../lib/read-capped.ts'

// POST /api/github/webhook (docs/ARCHITECTURE.md §4.4, D-48). Public in requireOwner: the HMAC signature is its auth.
// A signed `push` is only a signal: the catalog is brought in line with HEAD of the content repo, so the payload is
// never decoded or parsed (that cost more CPU than everything else for large pushes). Pushes to other branches or to
// the backup repo cost one GitHub call and change nothing.

export interface WebhookDeps {
  /** The content repo client for one request; throws GitHubAppConfigError when the App is not configured. */
  contentRepo(env: Env, db: Db): ContentRepo
  now(): number
}

export const defaultWebhookDeps: WebhookDeps = {
  contentRepo: (env, db) => createGitHubContentRepo(getGitHubApp(env, createD1KvCache(db)), parseContentRepoEnv(env)),
  now: () => Date.now(),
}

// GitHub delivery ids are GUIDs and event names are snake_case; anything else is refused before it reaches D1.
const DELIVERY_ID = /^[A-Za-z0-9-]{1,64}$/
const EVENT_NAME = /^[a-z_]{1,64}$/
const DONE: WebhookDeliveryStatus = 'done'
const FAILED: WebhookDeliveryStatus = 'failed'

/**
 * Records the delivery, atomically: true when this request should handle it (new, or failed before), false for a
 * redelivery of one already handled. A Worker that dies mid-run leaves `done` behind; the head pointer did not move,
 * so the next push or the cron (T2.5) finishes the work.
 *
 * The key is the body signature, not the X-GitHub-Delivery header: that header is not signed, so a leaked delivery
 * replayed with fresh ids would otherwise run (and write a row) every time. GitHub redelivers the same body.
 */
async function claimDelivery(db: Db, key: string, event: string, at: number): Promise<boolean> {
  const receivedAt = new Date(at)
  const claimed = await db
    .insert(webhookDeliveries)
    .values({ deliveryId: key, event, receivedAt, status: DONE })
    .onConflictDoUpdate({
      target: webhookDeliveries.deliveryId,
      set: { receivedAt, status: DONE },
      setWhere: eq(webhookDeliveries.status, FAILED),
    })
    .returning({ deliveryId: webhookDeliveries.deliveryId })
  return claimed.length > 0
}

async function markFailed(db: Db, key: string, deliveryId: string): Promise<void> {
  try {
    await db.update(webhookDeliveries).set({ status: FAILED }).where(eq(webhookDeliveries.deliveryId, key))
  } catch (error) {
    console.error(`GitHub webhook ${deliveryId}: status update failed: ${(error as Error).name}`)
  }
}

/** The raw body, or null when it is over MAX_WEBHOOK_BYTES. GitHub always sends Content-Length. */
async function readBody(request: Request): Promise<Uint8Array | null> {
  const declared = request.headers.get('content-length')
  if (declared === null) return readBytesCapped(request.body, MAX_WEBHOOK_BYTES)
  if (!/^\d+$/.test(declared) || Number(declared) > MAX_WEBHOOK_BYTES) {
    await request.body?.cancel()
    return null
  }
  // The runtime ends the body at Content-Length; the check after the native read does not rely on it.
  const bytes = new Uint8Array(await request.arrayBuffer())
  return bytes.byteLength > MAX_WEBHOOK_BYTES ? null : bytes
}

export function githubWebhookRoutes(deps: WebhookDeps = defaultWebhookDeps) {
  const app = new Hono<AppEnv>()

  app.post('/', async (c) => {
    let secret: string
    try {
      secret = parseWebhookSecret(c.env)
    } catch (error) {
      console.error((error as Error).message)
      return apiError(c, 503, 'webhook_not_configured', 'Webhook is not configured')
    }

    const body = await readBody(c.req.raw)
    if (!body) return apiError(c, 413, 'payload_too_large', 'Payload too large')
    const signature = c.req.header('x-hub-signature-256') ?? ''
    if (!(await verifyWebhookSignature(secret, body, signature))) {
      return apiError(c, 401, 'invalid_signature', 'Invalid signature')
    }
    const key = signature.slice('sha256='.length).toLowerCase()

    const event = c.req.header('x-github-event') ?? ''
    const deliveryId = c.req.header('x-github-delivery') ?? ''
    if (!EVENT_NAME.test(event) || !DELIVERY_ID.test(deliveryId)) {
      return apiError(c, 400, 'bad_request', 'Missing or invalid GitHub delivery headers')
    }
    if (event === 'ping') return c.json({ ok: true })
    if (event !== 'push') return c.json({ ignored: event }, 202)

    const db = createDb(c.env.DB)
    if (!(await claimDelivery(db, key, event, deps.now()))) return c.json({ duplicate: true })
    try {
      return c.json(await reconcileCatalog({ db, repo: deps.contentRepo(c.env, db), now: deps.now }))
    } catch (error) {
      await markFailed(db, key, deliveryId)
      if (error instanceof GitHubAppConfigError) {
        console.error(error.message)
        return apiError(c, 503, 'github_not_configured', 'GitHub App is not configured')
      }
      if (error instanceof GitHubApiError || error instanceof ContentRepoError) {
        // Their messages name the endpoint and status only, never a token or repo data.
        console.error(`GitHub webhook ${deliveryId} failed: ${error.message}`)
        return apiError(c, 502, 'github_error', 'GitHub request failed')
      }
      throw error
    }
  })

  return app
}
