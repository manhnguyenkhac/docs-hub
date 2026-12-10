import { env, exports } from 'cloudflare:workers'
import { createDb, eq, kvCache, pages, pageVersions, webhookDeliveries } from '@docs-hub/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthState } from '../auth/index.ts'
import { GITHUB_WEBHOOK_PATH, MAX_WEBHOOK_BYTES } from '../github/webhook.ts'
import { createApp } from '../index.ts'
import { TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'

const db = createDb(env.DB)
const SECRET = (env as unknown as Record<string, string>).GITHUB_WEBHOOK_SECRET ?? ''
const NOW = Date.parse('2026-12-10T08:00:00Z')
let content: FakeContentRepo
let app: ReturnType<typeof createApp>
let deliveries = 0

beforeEach(async () => {
  await db.batch([db.delete(pages), db.delete(pageVersions), db.delete(webhookDeliveries), db.delete(kvCache)])
  content = createFakeContentRepo()
  app = createApp(getAuthState, { contentRepo: () => content.repo, now: () => NOW })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** A push payload shaped like GitHub's (invented data); only `ref` and `repository.full_name` are read. */
function pushPayload(after: string, overrides: { ref?: string; repo?: string } = {}) {
  const fullName = overrides.repo ?? 'owner-test/docs-hub-content'
  const commit = {
    id: after,
    tree_id: 'f'.repeat(40),
    message: 'Cập nhật trang',
    timestamp: '2026-12-10T15:00:00+07:00',
    author: { name: 'Owner Test', username: 'owner-test' },
    added: ['pages/cai-dat/page.json'],
    removed: [],
    modified: ['pages/cai-dat/site/index.html'],
  }
  return {
    ref: overrides.ref ?? 'refs/heads/main',
    before: '0'.repeat(40),
    after,
    created: false,
    deleted: false,
    forced: false,
    compare: `https://github.test/${fullName}/compare/000000...${after.slice(0, 6)}`,
    commits: [commit],
    head_commit: commit,
    repository: { id: 7, name: fullName.split('/')[1], full_name: fullName, private: true, default_branch: 'main' },
    pusher: { name: 'owner-test' },
    sender: { login: 'owner-test', id: 1001, type: 'User' },
    installation: { id: 42 },
  }
}

async function signature(body: string, secret = SECRET): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)))
  return `sha256=${[...mac].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

interface Delivery {
  event?: string
  id?: string
  body?: string
  signature?: string | null
  headers?: Record<string, string>
}

async function webhookRequest(delivery: Delivery = {}): Promise<Request> {
  const body = delivery.body ?? JSON.stringify(pushPayload(content.headSha))
  const headers = new Headers({
    'content-type': 'application/json',
    'user-agent': 'GitHub-Hookshot/test',
    // GitHub always sends Content-Length; a string body alone does not set it in workerd.
    'content-length': String(new TextEncoder().encode(body).byteLength),
    'x-github-event': delivery.event ?? 'push',
    'x-github-delivery': delivery.id ?? `00000000-0000-4000-8000-${String(++deliveries).padStart(12, '0')}`,
    ...delivery.headers,
  })
  const signed = delivery.signature === undefined ? await signature(body) : delivery.signature
  if (signed !== null) headers.set('x-hub-signature-256', signed)
  return new Request(`${TEST_HUB_ORIGIN}${GITHUB_WEBHOOK_PATH}`, { method: 'POST', headers, body })
}

async function deliver(delivery: Delivery = {}, bindings: object = env): Promise<Response> {
  return app.fetch(await webhookRequest(delivery), bindings)
}

const body = async (response: Response) => (await response.json()) as Record<string, unknown>
const errorCode = async (response: Response) => ((await body(response)).error as { code: string }).code
const catalog = async () => (await db.select({ slug: pages.slug, title: pages.title }).from(pages)).sort()
const deliveryRows = () => db.select().from(webhookDeliveries)
/** The webhook_deliveries key of a body: its signature hex (D-48). */
const deliveryKey = async (raw: string) => (await signature(raw)).slice('sha256='.length)

describe('POST /api/github/webhook', () => {
  it('adds, edits and removes pages from signed push deliveries', async () => {
    const added = await content.push('Thêm trang', {
      'cai-dat': { meta: pageMeta('Cài đặt') },
      'so-tay': { meta: pageMeta('Sổ tay') },
    })
    const first = await deliver()
    expect(first.status).toBe(200)
    expect(await body(first)).toMatchObject({ commit: added, updated: ['cai-dat', 'so-tay'], removed: [] })
    expect(first.headers.get('cache-control')).toBe('no-store')

    await content.push('Sửa trang', { 'cai-dat': { meta: pageMeta('Cài đặt bản mới') } })
    expect(await body(await deliver())).toMatchObject({ updated: ['cai-dat'], removed: [] })

    await content.push('Xoá trang', { 'so-tay': null })
    expect(await body(await deliver())).toMatchObject({ updated: [], removed: ['so-tay'] })

    expect(await catalog()).toEqual([{ slug: 'cai-dat', title: 'Cài đặt bản mới' }])
    expect((await deliveryRows()).map((row) => [row.event, row.status])).toEqual([
      ['push', 'done'],
      ['push', 'done'],
      ['push', 'done'],
    ])
  })

  it.each([
    ['no signature', { signature: null }],
    ['a signature made with another secret', { secretOverride: 'another-secret-0123456789-abcdefghijkl' }],
    ['a signature of another body', { signedBody: '{"ref":"refs/heads/main"}' }],
    ['a SHA-1 signature', { signature: 'sha1=0123456789abcdef0123456789abcdef01234567' }],
  ])('refuses %s before reading GitHub or writing D1', async (_case, options) => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const raw = JSON.stringify(pushPayload(content.headSha))
    let signed: string | null | undefined = 'signature' in options ? options.signature : undefined
    if ('secretOverride' in options) signed = await signature(raw, options.secretOverride)
    if ('signedBody' in options) signed = await signature(options.signedBody)

    const response = await deliver({ body: raw, signature: signed })

    expect(response.status).toBe(401)
    expect(await errorCode(response)).toBe('invalid_signature')
    expect(content.requests).toEqual([])
    expect(await deliveryRows()).toEqual([])
    expect(await catalog()).toEqual([])
  })

  it.each([
    ['a redelivery (same id, same body)', '11111111-2222-4333-8444-555555555555'],
    ['a replay of a signed body under a new delivery id', '66666666-2222-4333-8444-555555555555'],
  ])('does not process %s again', async (_case, secondId) => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const raw = JSON.stringify(pushPayload(content.headSha))
    expect((await deliver({ id: '11111111-2222-4333-8444-555555555555', body: raw })).status).toBe(200)
    const requests = content.requests.length
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })

    const again = await deliver({ id: secondId, body: raw })

    expect(again.status).toBe(200)
    expect(await body(again)).toEqual({ duplicate: true })
    expect(content.requests).toHaveLength(requests)
    expect(await catalog()).toEqual([{ slug: 'cai-dat', title: 'Cài đặt' }])
    expect(await deliveryRows()).toHaveLength(1)
  })

  it('runs a failed delivery again when it is redelivered', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const id = '22222222-2222-4333-8444-555555555555'
    content.failNext(500)

    const failed = await deliver({ id })
    expect(failed.status).toBe(502)
    expect(await errorCode(failed)).toBe('github_error')
    expect(error).toHaveBeenCalledWith(
      `GitHub webhook ${id} failed: GitHub GET /repos/{owner}/{repo}/branches/{branch} returned 500`,
    )
    expect((await deliveryRows())[0]?.status).toBe('failed')

    const retried = await deliver({ id })
    expect(retried.status).toBe(200)
    expect(await catalog()).toEqual([{ slug: 'cai-dat', title: 'Cài đặt' }])
    expect((await deliveryRows())[0]?.status).toBe('done')
  })

  it('lets the next push finish the work of a delivery whose Worker died mid-run', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const raw = JSON.stringify(pushPayload(content.headSha))
    // Claimed as done, then nothing more happened: the head pointer did not move.
    await db.insert(webhookDeliveries).values({ deliveryId: await deliveryKey(raw), event: 'push', status: 'done' })

    expect(await body(await deliver({ body: raw }))).toEqual({ duplicate: true })
    expect(await catalog()).toEqual([])
    await content.push('Trang khác', { 'so-tay': { meta: pageMeta('Sổ tay') } })
    expect(await body(await deliver())).toMatchObject({ updated: ['cai-dat', 'so-tay'] })
  })

  it('answers a ping without touching D1', async () => {
    const response = await deliver({ event: 'ping', body: JSON.stringify({ zen: 'Keep it logically awesome.' }) })
    expect(response.status).toBe(200)
    expect(await body(response)).toEqual({ ok: true })
    expect(await deliveryRows()).toEqual([])
  })

  it('acknowledges other events with 202 and reads nothing', async () => {
    const response = await deliver({ event: 'installation_repositories', body: JSON.stringify({ action: 'added' }) })
    expect(response.status).toBe(202)
    expect(await body(response)).toEqual({ ignored: 'installation_repositories' })
    expect(content.requests).toEqual([])
    expect(await deliveryRows()).toEqual([])
  })

  it.each([
    ['a push to another branch', { ref: 'refs/heads/import-history' }],
    ['a tag push', { ref: 'refs/tags/v1' }],
    ['a push to the backup repo', { repo: 'owner-test/docs-hub-backup' }],
  ])('treats %s as a signal: it reads only the branch tip of main and changes nothing', async (_case, options) => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    await deliver()
    content.requests.length = 0

    const response = await deliver({ body: JSON.stringify(pushPayload(content.headSha, options)) })

    expect(response.status).toBe(200)
    expect(await body(response)).toMatchObject({ upToDate: true })
    expect(content.requests).toEqual(['/repos/owner-test/docs-hub-content/branches/main'])
  })

  it('never decodes the payload: a signed push of any body reconciles with HEAD', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const response = await deliver({ body: 'ÿ not JSON' })
    expect(response.status).toBe(200)
    expect(await catalog()).toEqual([{ slug: 'cai-dat', title: 'Cài đặt' }])
  })

  it('refuses a body over the limit, declared or streamed, before checking it', async () => {
    const big = JSON.stringify({ padding: 'x'.repeat(MAX_WEBHOOK_BYTES) })
    const declared = await deliver({ body: big })
    expect(declared.status).toBe(413)
    const request = new Request(`${TEST_HUB_ORIGIN}${GITHUB_WEBHOOK_PATH}`, {
      method: 'POST',
      headers: { 'content-length': String(MAX_WEBHOOK_BYTES + 1) },
      body: new Uint8Array(MAX_WEBHOOK_BYTES + 1),
    })
    expect((await app.fetch(request, env)).status).toBe(413)

    const small = await webhookRequest({ body: '{}' })
    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024))
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_WEBHOOK_BYTES) controller.close()
        else {
          sent += chunk.byteLength
          controller.enqueue(chunk)
        }
      },
    })
    const headers = new Headers(small.headers)
    headers.delete('content-length')
    const streamed = await app.fetch(new Request(small.url, { method: 'POST', headers, body: stream }), env)
    expect(streamed.status).toBe(413)
    expect(await deliveryRows()).toEqual([])
  })

  it.each([
    ['no delivery id', { 'x-github-delivery': '' }],
    ['an odd delivery id', { 'x-github-delivery': "1'; DROP TABLE pages; --" }],
    ['no event', { 'x-github-event': '' }],
  ])('refuses a signed delivery with %s', async (_case, headers) => {
    const response = await deliver({ headers })
    expect(response.status).toBe(400)
    expect(await deliveryRows()).toEqual([])
  })

  it.each([
    ['the webhook secret is missing', { GITHUB_WEBHOOK_SECRET: undefined }, 'GITHUB_WEBHOOK_SECRET'],
    ['the webhook secret is short', { GITHUB_WEBHOOK_SECRET: 'short-secret' }, 'GITHUB_WEBHOOK_SECRET'],
  ])('answers 503 when %s and logs only the variable name', async (_case, override, name) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await deliver({}, { ...env, ...override })
    expect(response.status).toBe(503)
    expect(await errorCode(response)).toBe('webhook_not_configured')
    expect(error.mock.calls.map((call) => call.join(' '))).toEqual([expect.stringMatching(new RegExp(`: ${name}$`))])
    expect(await deliveryRows()).toEqual([])
  })
})

describe('POST /api/github/webhook in the Worker', () => {
  it('needs no session but marks the delivery failed while the GitHub App is not configured', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await exports.default.fetch(await webhookRequest())

    expect(response.status).toBe(503)
    expect(await errorCode(response)).toBe('github_not_configured')
    expect((await deliveryRows()).map((row) => row.status)).toEqual(['failed'])
    expect(error).toHaveBeenCalledWith(
      'GitHub App is not configured: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY',
    )
  })

  it('refuses a wrong signature', async () => {
    const response = await exports.default.fetch(await webhookRequest({ signature: `sha256=${'0'.repeat(64)}` }))
    expect(response.status).toBe(401)
  })

  it.each(['GET', 'PUT'])('keeps %s on the webhook path behind the owner session', async (method) => {
    const response = await exports.default.fetch(
      new Request(`${TEST_HUB_ORIGIN}${GITHUB_WEBHOOK_PATH}`, { method, headers: { origin: TEST_HUB_ORIGIN } }),
    )
    expect(response.status).toBe(401)
  })
})

describe('webhook delivery rows', () => {
  it('store the body signature as the key, the event and server time', async () => {
    await content.push('Trang', { 'cai-dat': { meta: pageMeta('Cài đặt') } })
    const raw = JSON.stringify(pushPayload(content.headSha))
    await deliver({ body: raw })
    const key = await deliveryKey(raw)
    const [row] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.deliveryId, key))
    expect(row).toEqual({ deliveryId: key, event: 'push', status: 'done', receivedAt: new Date(NOW) })
  })
})
