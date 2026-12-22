// DEMO ONLY. What happens after a push to the content repo: GitHub tells the hub (webhook), the deploy workflow uploads
// every page the push changed and reports the result (POST /api/deploys), and the gate stands in front of the files.
import { apiTokens, type Db } from '@docs-hub/db'
import { type DeployReport, generateApiToken, hmacSha256, sha256Hex, toHex } from '@docs-hub/shared'
import { createGate } from '../../../gate/src/server/gate.ts'
import { parsePageMeta } from '../catalog/reconcile.ts'
import { GITHUB_WEBHOOK_PATH } from '../github/webhook.ts'
import type { FakeContentRepo } from '../test/fake-content-repo.ts'
import { gateSettings, PAGES_HOST, WEBHOOK_SECRET } from './settings.ts'
import { type DeployedSite, serveSite } from './site-files.ts'

type Gate = ReturnType<typeof createGate>

export interface Deploys {
  /** Delivers the push of `commit` and deploys it at once, for the sample pages. */
  deployNow(commit: string): Promise<void>
  /** The same for every push since the last call, with the delay of a real deploy; null when there is none. */
  deployPushes(): Promise<unknown> | null
  /** The page's answer through the gate, or null when it was never deployed. */
  openPage(slug: string, request: Request, ctx: ExecutionContext): Promise<Response> | null
}

interface DeployOptions {
  db: Db
  content: FakeContentRepo
  callHub: (request: Request) => Promise<Response>
  origin: string
  delayMs: number
}

export async function createDeploys({ db, content, callHub, origin, delayMs }: DeployOptions): Promise<Deploys> {
  // Every deployment has its own isolates, so its own gate with an empty cache.
  const live = new Map<string, { site: DeployedSite; gate: Gate }>()
  /** The last push that was taken care of. */
  let handled = ''

  const token = generateApiToken()
  const name = 'Deploy giả lập (bản dùng thử cần token này)'
  await db.insert(apiTokens).values({ name, scopes: ['deploys:report'], tokenHash: await sha256Hex(token) })

  async function post(path: string, body: string, headers: Record<string, string>): Promise<void> {
    const response = await callHub(new Request(origin + path, { method: 'POST', body, headers }))
    if (!response.ok) console.error(`Demo: POST ${path} answered ${response.status}: ${await response.text()}`)
  }

  async function deliverPush(commit: string): Promise<void> {
    const body = JSON.stringify({ ref: 'refs/heads/main', after: commit })
    await post(GITHUB_WEBHOOK_PATH, body, {
      'Content-Type': 'application/json',
      'X-GitHub-Event': 'push',
      'X-GitHub-Delivery': crypto.randomUUID(),
      'X-Hub-Signature-256': `sha256=${toHex(await hmacSha256(WEBHOOK_SECRET, body))}`,
    })
  }

  async function deployPage(commit: string, slug: string, tree: string): Promise<void> {
    const meta = parsePageMeta(await content.repo.readPageJson(commit, slug))
    if (!meta) return
    const read = async (path: string) => {
      const sha = content.shaAt(`pages/${slug}/site/${path}`, commit)
      return (sha && (await content.pageRepo.readBlob(sha))?.body) || null
    }
    live.set(slug, { site: { slug, commit, entry: meta.entry, spa: meta.spa, read }, gate: createGate() })
    const deploymentId = crypto.randomUUID()
    const url = `https://${deploymentId.slice(0, 8)}.${PAGES_HOST}`
    const report: DeployReport = { slug, commit, tree, status: 'live', deploymentId, url }
    await post('/api/deploys', JSON.stringify(report), {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    })
  }

  async function deployCommit(commit: string): Promise<void> {
    const [parent] = content.commit(commit).parents
    for (const { slug, treeSha } of await content.repo.listPageDirs(commit)) {
      if (content.shaAt(`pages/${slug}`, parent) !== treeSha) await deployPage(commit, slug, treeSha)
    }
  }

  return {
    async deployNow(commit) {
      await deliverPush(commit)
      await deployCommit(commit)
      handled = commit
    },
    deployPushes() {
      const pushes: string[] = []
      for (let sha = content.headSha; sha !== handled; sha = content.commit(sha).parents[0] ?? handled)
        pushes.unshift(sha)
      if (pushes.length === 0) return null
      handled = content.headSha
      return (async () => {
        for (const commit of pushes) await deliverPush(commit)
        await scheduler.wait(delayMs)
        for (const commit of pushes) await deployCommit(commit)
      })()
    },
    openPage(slug, request, ctx) {
      const deployment = live.get(slug)
      if (!deployment) return null
      const { site, gate } = deployment
      const files = (input: RequestInfo | URL) => serveSite(site, input instanceof Request ? input.url : String(input))
      // The part of a Pages Functions context that the gate uses.
      const context = {
        request,
        env: { DB: db.$client, ASSETS: { fetch: files }, ...gateSettings(origin) },
        next: (forwarded?: Request) => files(forwarded ?? request),
        waitUntil: (work: Promise<unknown>) => ctx.waitUntil(work),
      }
      return gate(context as unknown as Parameters<Gate>[0])
    },
  }
}
