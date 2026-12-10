// Measurement-only scenarios for the push webhook (T2.4, D-48), run by github-cpu.ts. The content repo is the
// in-process fake, so its routing and JSON work count too and the numbers lean high. Never imported by worker/index.ts.

import { env } from 'cloudflare:workers'
import { type Db, kvCache, pages, pageVersions, webhookDeliveries } from '@docs-hub/db'
import { CONTENT_HEAD_KEY, MAX_PAGES_PER_RUN } from '../catalog/reconcile.ts'
import { GITHUB_WEBHOOK_PATH, MAX_WEBHOOK_BYTES } from '../github/webhook.ts'
import { createApp } from '../index.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'

const SECRET = 'measure-only-webhook-secret-0123456789abcdef'
const PAGE_COUNT = 20
const ORIGIN = 'https://hub.measure'

interface SignedDelivery {
  body: string
  headers: Record<string, string>
}

export interface WebhookSetup {
  db: Db
  content: FakeContentRepo
  app: ReturnType<typeof createApp>
  bindings: Record<string, unknown>
  deliveries: SignedDelivery[]
  /** Commits to move main to, one per profiled operation. */
  heads: string[]
  counter: number
}

async function sign(body: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)))
  return `sha256=${[...mac].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/** A GitHub-shaped push payload; `files` paths per commit make it as large as needed. */
function pushPayload(after: string, commits: number, filesPerCommit: number): string {
  const list = Array.from({ length: commits }, (_, c) => ({
    id: after,
    message: `Cập nhật trang ${c}`,
    timestamp: '2026-12-10T15:00:00+07:00',
    author: { name: 'Owner', username: 'owner-test' },
    added: [],
    removed: [],
    modified: Array.from(
      { length: filesPerCommit },
      (_, f) => `pages/trang-${c % PAGE_COUNT}/site/assets/file-${f}.html`,
    ),
  }))
  return JSON.stringify({
    ref: 'refs/heads/main',
    before: '0'.repeat(40),
    after,
    commits: list,
    head_commit: list.at(-1),
    repository: { id: 7, name: 'docs-hub-content', full_name: 'owner-test/docs-hub-content', private: true },
    pusher: { name: 'owner-test' },
    sender: { login: 'owner-test', id: 1001 },
    installation: { id: 42 },
  })
}

async function signedDelivery(s: WebhookSetup, body: string): Promise<SignedDelivery> {
  s.counter += 1
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'content-length': String(new TextEncoder().encode(body).byteLength),
      'x-github-event': 'push',
      'x-github-delivery': `00000000-0000-4000-8000-${String(s.counter).padStart(12, '0')}`,
      'x-hub-signature-256': await sign(body),
    },
  }
}

const allPages = (version: string, count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `trang-${i}`,
      { meta: pageMeta(`Trang số ${i}`, { summary: 'Hướng dẫn cài đặt và vận hành' }), site: version },
    ]),
  )

export async function setupWebhook(db: Db): Promise<WebhookSetup> {
  const content = createFakeContentRepo()
  await content.push('Khởi tạo', allPages('v0', PAGE_COUNT))
  const app = createApp(() => ({ ok: false, reason: 'not used by the webhook' }), {
    contentRepo: () => content.repo,
    now: () => Date.now(),
  })
  const bindings = { ...env, GITHUB_WEBHOOK_SECRET: SECRET, GITHUB_CONTENT_REPO: 'owner-test/docs-hub-content' }
  const s: WebhookSetup = { db, content, app, bindings, deliveries: [], heads: [], counter: 0 }
  await db.batch([db.delete(pages), db.delete(pageVersions), db.delete(webhookDeliveries), db.delete(kvCache)])
  // Bring the catalog to HEAD once, so the no-op scenarios start up to date.
  await send(s, await signedDelivery(s, pushPayload(content.headSha, 1, 3)))
  return s
}

async function send(s: WebhookSetup, delivery: SignedDelivery): Promise<void> {
  const response = await s.app.request(
    `${ORIGIN}${GITHUB_WEBHOOK_PATH}`,
    { method: 'POST', headers: delivery.headers, body: delivery.body },
    s.bindings,
  )
  if (response.status !== 200) throw new Error(`webhook answered ${response.status}`)
  await response.body?.cancel()
}

/** The largest payload of whole 330-file commits that stays within MAX_WEBHOOK_BYTES. */
function largestPayload(after: string): string {
  let best = pushPayload(after, 1, 330)
  for (let commits = 2; ; commits++) {
    const next = pushPayload(after, commits, 330)
    if (new TextEncoder().encode(next).byteLength > MAX_WEBHOOK_BYTES) return best
    best = next
  }
}

/** Prepares `repeat` signed deliveries whose HEAD is already processed (verify, claim, branch and pointer read). */
async function prepareNoop(s: WebhookSetup, repeat: number, payload: (after: string) => string): Promise<void> {
  await s.db
    .insert(kvCache)
    .values({ key: CONTENT_HEAD_KEY, value: s.content.headSha })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { value: s.content.headSha },
    })
  const body = payload(s.content.headSha)
  s.deliveries = []
  for (let i = 0; i < repeat; i++) s.deliveries.push(await signedDelivery(s, body))
}

/** Prepares `repeat` commits that each change `changed` pages, and one signed delivery per commit. */
async function prepareChanges(s: WebhookSetup, repeat: number, changed: number): Promise<void> {
  s.deliveries = []
  s.heads = []
  for (let i = 0; i < repeat; i++) {
    s.counter += 1
    const sha = await s.content.push(`Sửa ${changed} trang`, allPages(`v${s.counter}`, changed))
    s.heads.push(sha)
    s.deliveries.push(await signedDelivery(s, pushPayload(sha, 1, changed)))
  }
  s.heads.reverse()
  s.deliveries.reverse()
}

export const WEBHOOK_PREPARE: Record<string, (s: WebhookSetup, repeat: number) => Promise<void>> = {
  // A typical push (3 commits, a few files) when the catalog is already at HEAD.
  'webhook-noop': (s, repeat) => prepareNoop(s, repeat, (after) => pushPayload(after, 3, 5)),
  // The largest body accepted: the HMAC over it dominates.
  'webhook-noop-max-body': (s, repeat) => prepareNoop(s, repeat, largestPayload),
  'webhook-1-page': (s, repeat) => prepareChanges(s, repeat, 1),
  // MAX_PAGES_PER_RUN pages in one run: the heaviest reconcile a request does.
  'webhook-max-pages': (s, repeat) => prepareChanges(s, repeat, MAX_PAGES_PER_RUN),
}

async function sendNext(s: WebhookSetup): Promise<void> {
  const delivery = s.deliveries.pop()
  if (!delivery) throw new Error('webhook scenario needs POST /prepare/<name> first')
  const head = s.heads.pop()
  if (head) s.content.moveHead(head)
  await send(s, delivery)
}

export const WEBHOOK_SCENARIOS: Record<string, (s: WebhookSetup) => Promise<unknown>> = Object.fromEntries(
  Object.keys(WEBHOOK_PREPARE).map((name) => [name, sendNext]),
)
