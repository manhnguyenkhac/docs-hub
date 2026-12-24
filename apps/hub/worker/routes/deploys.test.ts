import { env } from 'cloudflare:workers'
import { apiTokens, createDb, eq, kvCache, pageAccess, pages, pageVersions, user } from '@docs-hub/db'
import type { DeployReport } from '@docs-hub/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcileCatalog } from '../catalog/reconcile.ts'
import { createFakeContentRepo, type FakeContentRepo, pageMeta } from '../test/fake-content-repo.ts'
import { callHub, errorCode, issueToken, signInOwner } from '../test/hub-client.ts'

// The workflow's report and the webhook's reconcile start from the same push; these tests run them in either order.

const db = createDb(env.DB)
const VALID = { slug: 'cai-dat', commit: 'a'.repeat(40), tree: 'b'.repeat(40), status: 'live' }
let content: FakeContentRepo
let token: string

beforeEach(async () => {
  await db.batch([
    db.delete(user),
    db.delete(apiTokens),
    db.delete(pages),
    db.delete(pageVersions),
    db.delete(pageAccess),
    db.delete(kvCache),
  ])
  content = createFakeContentRepo()
  token = await issueToken(db, ['deploys:report'])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

interface Deploy {
  commit: string
  tree: string
}

const post = (body: unknown) => callHub('/api/deploys', { method: 'POST', token, body })
const reconcile = () => reconcileCatalog({ db, repo: content.repo })
const versions = () => db.select().from(pageVersions).where(eq(pageVersions.slug, 'cai-dat')).orderBy(pageVersions.id)
const summary = async () => (await versions()).map((v) => [v.commitSha, v.deployStatus, v.deploymentId])
/** The version the catalog shows for the page. */
const current = async () => {
  const [page] = await db.select().from(pages).where(eq(pages.slug, 'cai-dat'))
  return (await versions()).find((version) => version.id === page?.currentVersionId)
}

/** Pushes content `site` of the page; returns its commit and tree as the workflow would report them. */
async function push(site: string): Promise<Deploy> {
  const commit = await content.push(`Bản ${site}`, { 'cai-dat': { meta: pageMeta('Cài đặt'), site } })
  const dir = (await content.repo.listPageDirs(commit)).find((entry) => entry.slug === 'cai-dat')
  return { commit, tree: dir?.treeSha ?? '' }
}
let edits = 0
const pushOtherPage = () => content.push('Trang khác', { 'so-tay': { meta: pageMeta(`Sổ tay ${++edits}`) } })

async function report(
  deploy: Deploy,
  status: DeployReport['status'],
  fields: Partial<DeployReport> = {},
): Promise<void> {
  const response = await post({ slug: 'cai-dat', ...deploy, status, ...fields })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true })
}

describe('POST /api/deploys', () => {
  it('accepts only a token of scope deploys:report', async () => {
    const jar = await signInOwner()
    const wrong = await issueToken(db, ['pages:write', 'sync:import', 'backup:read'])
    const cookie = await callHub('/api/deploys', { method: 'POST', jar, body: VALID })
    expect(cookie.status).toBe(401)
    expect(await errorCode(cookie)).toBe('token_required')
    expect((await callHub('/api/deploys', { method: 'POST', body: VALID })).status).toBe(401)
    expect((await callHub('/api/deploys', { method: 'POST', token: wrong, body: VALID })).status).toBe(403)
    expect(await versions()).toEqual([])
  })

  it.each([
    ['no JSON', 'x'],
    ['an invalid slug', { ...VALID, slug: 'Cai_Dat' }],
    ['a short commit', { ...VALID, commit: 'abc' }],
    ['no tree', { ...VALID, tree: undefined }],
    ['an unknown status', { ...VALID, status: 'pending' }],
    ['a URL that is not https', { ...VALID, url: 'javascript:alert(1)' }],
    ['a plain http URL', { ...VALID, url: 'http://abc.pages.test' }],
    ['an unknown field', { ...VALID, source: 'hub' }],
  ])('refuses %s', async (_case, body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe('bad_request')
    expect(await versions()).toEqual([])
  })
})

describe('when the webhook came first', () => {
  it('the report lands on the version of the commit', async () => {
    const deploy = await push('v1')
    await reconcile()
    await report(deploy, 'live', { deploymentId: 'dep-1', url: 'https://abc123.pages.test' })
    expect(await versions()).toHaveLength(1)
    expect(await current()).toMatchObject({
      commitSha: deploy.commit,
      deployStatus: 'live',
      deploymentId: 'dep-1',
      deployUrl: 'https://abc123.pages.test',
    })
  })

  it('the report finds the version by its tree when it is recorded under a later HEAD', async () => {
    const deploy = await push('v1')
    const head = await pushOtherPage()
    await reconcile()
    await report(deploy, 'failed')
    expect(await versions()).toHaveLength(1)
    expect(await current()).toMatchObject({ commitSha: head, deployStatus: 'failed' })
    // The workflow runs again and succeeds.
    await report(deploy, 'live')
    expect(await current()).toMatchObject({ commitSha: head, deployStatus: 'live' })
  })

  it('a failed redeploy of unchanged content leaves the live version alone', async () => {
    const deploy = await push('v1')
    await reconcile()
    await report(deploy, 'live', { deploymentId: 'dep-1' })
    await report({ commit: await pushOtherPage(), tree: deploy.tree }, 'failed', { deploymentId: 'dep-2' })
    expect(await summary()).toEqual([[deploy.commit, 'live', 'dep-1']])
  })
})

describe('when the report came first', () => {
  it.each(['live', 'failed'] as const)('a new page starts with the status `%s`', async (status) => {
    const deploy = await push('v1')
    await report(deploy, status, { deploymentId: 'dep-1' })
    await reconcile()
    expect(await summary()).toEqual([[deploy.commit, status, 'dep-1']])
    expect(await current()).toMatchObject({ source: 'push', treeSha: deploy.tree })
  })

  it('the status survives a HEAD that moved on to another page', async () => {
    const first = await push('v1')
    await reconcile()
    const deploy = await push('v2')
    await report(deploy, 'live', { deploymentId: 'dep-2' })
    await pushOtherPage()
    await reconcile()
    expect(await summary()).toEqual([
      [first.commit, 'pending', null],
      [deploy.commit, 'live', 'dep-2'],
    ])
    expect(await current()).toMatchObject({ commitSha: deploy.commit })
    // A later result of the same deploy still reaches the version the catalog shows.
    await report(deploy, 'failed')
    expect(await current()).toMatchObject({ deployStatus: 'failed' })
  })

  it('restored content is a new version, not the old one again', async () => {
    const first = await push('v1')
    await reconcile()
    await report(first, 'live', { deploymentId: 'dep-1' })
    const second = await push('v2')
    await reconcile()
    const restored = await push('v1')
    expect(restored.tree).toBe(first.tree)
    await report(restored, 'failed', { deploymentId: 'dep-3' })
    await reconcile()
    expect(await summary()).toEqual([
      [first.commit, 'live', 'dep-1'],
      [second.commit, 'pending', null],
      [restored.commit, 'failed', 'dep-3'],
    ])
    expect(await current()).toMatchObject({ commitSha: restored.commit })
  })
})

it('restored content waits for its own deploy result when the webhook comes first', async () => {
  const first = await push('v1')
  await reconcile()
  await report(first, 'live', { deploymentId: 'dep-1' })
  const second = await push('v2')
  await reconcile()
  await report(second, 'live', { deploymentId: 'dep-2' })
  const restored = await push('v1')
  await reconcile()
  expect(await summary()).toEqual([
    [first.commit, 'live', 'dep-1'],
    [second.commit, 'live', 'dep-2'],
    [restored.commit, 'pending', null],
  ])
})

describe('a late report of an older deploy', () => {
  it.each(['live', 'failed'] as const)('with `%s` changes only its own version', async (status) => {
    const old = await push('v1')
    await reconcile()
    const next = await push('v2')
    await reconcile()
    await report(next, 'live', { deploymentId: 'dep-2' })
    await report(old, status, { deploymentId: 'dep-1' })
    expect(await summary()).toEqual([
      [old.commit, status, 'dep-1'],
      [next.commit, 'live', 'dep-2'],
    ])
    expect(await current()).toMatchObject({ commitSha: next.commit })
  })

  it('does not touch a later version with the same content', async () => {
    const old = await push('v1')
    await reconcile()
    const next = await push('v2')
    await reconcile()
    const restored = await push('v1')
    await reconcile()
    await report(old, 'failed', { deploymentId: 'dep-1' })
    expect(await summary()).toEqual([
      [old.commit, 'failed', 'dep-1'],
      [next.commit, 'pending', null],
      [restored.commit, 'pending', null],
    ])
  })

  it('of a version the hub never recorded does not touch the current one', async () => {
    const skipped = await push('v1')
    const next = await push('v2')
    await reconcile()
    await report(skipped, 'failed')
    expect(await current()).toMatchObject({ commitSha: next.commit, deployStatus: 'pending' })
    await report(next, 'live')
    expect(await current()).toMatchObject({ commitSha: next.commit, deployStatus: 'live' })
  })
})

it.each(['hub', 'app-build'] as const)(
  'keeps a version the hub published (%s) when HEAD moved on before the webhook',
  async (source) => {
    const { commit, tree } = await push('v1')
    await db.insert(pageVersions).values({ slug: 'cai-dat', commitSha: commit, treeSha: tree, source })
    await pushOtherPage()
    await reconcile()
    expect(await versions()).toHaveLength(1)
    await report({ commit, tree }, 'live')
    expect(await current()).toMatchObject({ source, deployStatus: 'live' })
  },
)
