import { env } from 'cloudflare:workers'
import {
  createDb,
  desc,
  eq,
  getTableColumns,
  getTableName,
  gt,
  isNull,
  kvCache,
  or,
  pageAccess,
  pages,
  pageVersions,
  schema,
  sql,
  syncSnapshots,
} from '@docs-hub/db'
import { describe, expect, it } from 'vitest'

// The D1 state lives as long as the pool worker's Miniflare (no per-test rollback), so every test uses its own slug.
const db = createDb(env.DB)
// The schema module exports tables only; the cast keeps the loop simple (the hub does not import drizzle-orm itself).
const tables = Object.values(schema) as Parameters<typeof getTableColumns>[0][]

const newPage = (slug: string) => ({ slug, title: 'Cài đặt X', type: 'runbook', project: 'Dự án A', status: 'active' })

describe('D1 migrations', () => {
  it('creates the 16 tables of ARCHITECTURE §5', async () => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*'
       AND name NOT IN ('d1_migrations', 'sqlite_sequence') ORDER BY name`,
    ).all<{ name: string }>()
    const names = results.map((r) => r.name)
    expect(names).toEqual([
      'access_log',
      'account',
      'api_tokens',
      'kv_cache',
      'page_access',
      'page_versions',
      'pages',
      'rate_limits',
      'session',
      'share_links',
      'sync_chunks',
      'sync_snapshots',
      'used_grants',
      'user',
      'verification',
      'webhook_deliveries',
    ])
    expect(names).toEqual(tables.map((t) => getTableName(t)).sort())
  })

  it('matches every Drizzle column', async () => {
    for (const table of tables) {
      const name = getTableName(table)
      const { results } = await env.DB.prepare(`PRAGMA table_info("${name}")`).all<{ name: string }>()
      const expected = Object.values(getTableColumns(table)).map((c) => c.name)
      expect(results.map((r) => r.name).sort(), name).toEqual(expected.sort())
    }
  })
})

describe('pages', () => {
  it('inserts a page with page.json defaults', async () => {
    await db.insert(pages).values(newPage('cai-dat-mac-dinh'))
    const row = await db.query.pages.findFirst({ where: eq(pages.slug, 'cai-dat-mac-dinh') })
    expect(row).toMatchObject({
      tags: [],
      entry: 'index.html',
      spa: false,
      sync: false,
      searchText: '',
      customer: null,
      currentVersionId: null,
    })
    expect(row?.updatedAt).toBeInstanceOf(Date)
    expect(Math.abs(Date.now() - (row?.updatedAt.getTime() ?? 0))).toBeLessThan(60_000)
  })

  it('updates metadata and bumps updated_at', async () => {
    const slug = 'cai-dat-cap-nhat'
    const [before] = await db.insert(pages).values(newPage(slug)).returning()
    await db
      .update(pages)
      .set({ title: 'Cài đặt Y', tags: ['cai-dat', 'thu-nghiem'], spa: true, verifiedAt: '2026-11-05' })
      .where(eq(pages.slug, slug))
    const after = await db.query.pages.findFirst({ where: eq(pages.slug, slug) })
    expect(after).toMatchObject({
      title: 'Cài đặt Y',
      tags: ['cai-dat', 'thu-nghiem'],
      spa: true,
      verifiedAt: '2026-11-05',
    })
    expect(after?.updatedAt.getTime()).toBeGreaterThanOrEqual(before?.updatedAt.getTime() ?? Number.POSITIVE_INFINITY)
  })

  it('upserts by slug so a re-delivered push keeps one row', async () => {
    const slug = 'cai-dat-upsert'
    for (const title of ['Lần 1', 'Lần 2']) {
      await db
        .insert(pages)
        .values({ ...newPage(slug), title })
        .onConflictDoUpdate({ target: pages.slug, set: { title } })
    }
    const rows = await db.select().from(pages).where(eq(pages.slug, slug))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.title).toBe('Lần 2')
  })

  it('deletes only the catalog row', async () => {
    const slug = 'cai-dat-xoa'
    await db.batch([
      db.insert(pages).values(newPage(slug)),
      db.insert(pageAccess).values({ slug }),
      db.insert(pageVersions).values({ slug, commitSha: 'a'.repeat(40), source: 'hub' }),
    ])
    await db.delete(pages).where(eq(pages.slug, slug))
    expect(await db.query.pages.findFirst({ where: eq(pages.slug, slug) })).toBeUndefined()
    // No foreign keys between domain tables (D-41): the access rule and the history stay.
    expect(await db.query.pageAccess.findFirst({ where: eq(pageAccess.slug, slug) })).toBeDefined()
    expect(await db.select().from(pageVersions).where(eq(pageVersions.slug, slug))).toHaveLength(1)
  })
})

describe('page_access', () => {
  it('defaults to private, cred_version 1, no password', async () => {
    const [row] = await db.insert(pageAccess).values({ slug: 'quyen-mac-dinh' }).returning()
    expect(row).toMatchObject({ visibility: 'private', credVersion: 1, passwordHash: null, passwordSalt: null })
  })

  it('switches to password and bumps cred_version', async () => {
    const slug = 'quyen-mat-khau'
    await db.insert(pageAccess).values({ slug })
    await db
      .update(pageAccess)
      .set({
        visibility: 'password',
        passwordHash: 'hash-thu-nghiem',
        passwordSalt: 'salt-thu-nghiem',
        credVersion: sql`${pageAccess.credVersion} + 1`,
      })
      .where(eq(pageAccess.slug, slug))
    const row = await db.query.pageAccess.findFirst({ where: eq(pageAccess.slug, slug) })
    expect(row).toMatchObject({
      visibility: 'password',
      passwordHash: 'hash-thu-nghiem',
      passwordSalt: 'salt-thu-nghiem',
      credVersion: 2,
    })
  })

  it('allows one rule per slug', async () => {
    const slug = 'quyen-trung'
    await db.insert(pageAccess).values({ slug })
    await expect(db.insert(pageAccess).values({ slug, visibility: 'public' })).rejects.toThrow()
  })

  it('deletes a rule', async () => {
    const slug = 'quyen-xoa'
    await db.insert(pageAccess).values({ slug })
    await db.delete(pageAccess).where(eq(pageAccess.slug, slug))
    expect(await db.query.pageAccess.findFirst({ where: eq(pageAccess.slug, slug) })).toBeUndefined()
  })
})

describe('page_versions', () => {
  it('records versions as pending and lists newest first', async () => {
    const slug = 'phien-ban-danh-sach'
    const t = Date.UTC(2026, 10, 5, 8, 0, 0)
    const [first] = await db
      .insert(pageVersions)
      .values({ slug, commitSha: '1'.repeat(40), source: 'push', createdAt: new Date(t) })
      .returning()
    const [second] = await db
      .insert(pageVersions)
      .values({ slug, commitSha: '2'.repeat(40), source: 'hub', createdAt: new Date(t + 1000) })
      .returning()
    expect(Number.isInteger(first?.id)).toBe(true)
    expect(first).toMatchObject({ deployStatus: 'pending', message: '' })
    const rows = await db
      .select({ id: pageVersions.id })
      .from(pageVersions)
      .where(eq(pageVersions.slug, slug))
      .orderBy(desc(pageVersions.createdAt))
    expect(rows.map((r) => r.id)).toEqual([second?.id, first?.id])
  })

  it('marks a deploy live and points the page at it', async () => {
    const slug = 'phien-ban-live'
    await db.insert(pages).values(newPage(slug))
    const [version] = await db
      .insert(pageVersions)
      .values({ slug, commitSha: '3'.repeat(40), source: 'hub' })
      .returning()
    const id = version?.id ?? -1
    await db.batch([
      db
        .update(pageVersions)
        .set({ deployStatus: 'live', deploymentId: 'dep-1', deployUrl: 'https://abc.example.test' })
        .where(eq(pageVersions.id, id)),
      db.update(pages).set({ currentVersionId: id }).where(eq(pages.slug, slug)),
    ])
    expect(await db.query.pageVersions.findFirst({ where: eq(pageVersions.id, id) })).toMatchObject({
      deployStatus: 'live',
      deploymentId: 'dep-1',
      deployUrl: 'https://abc.example.test',
    })
    expect((await db.query.pages.findFirst({ where: eq(pages.slug, slug) }))?.currentVersionId).toBe(id)
  })

  it('keeps one version per slug and commit', async () => {
    const slug = 'phien-ban-trung'
    const version = { slug, commitSha: '4'.repeat(40), source: 'push' as const }
    await db.insert(pageVersions).values(version)
    await expect(db.insert(pageVersions).values(version)).rejects.toThrow()
    await db.insert(pageVersions).values(version).onConflictDoNothing()
    expect(await db.select().from(pageVersions).where(eq(pageVersions.slug, slug))).toHaveLength(1)
  })

  it('deletes a version', async () => {
    const slug = 'phien-ban-xoa'
    const [version] = await db
      .insert(pageVersions)
      .values({ slug, commitSha: '5'.repeat(40), source: 'import' })
      .returning()
    await db.delete(pageVersions).where(eq(pageVersions.id, version?.id ?? -1))
    expect(await db.select().from(pageVersions).where(eq(pageVersions.slug, slug))).toHaveLength(0)
  })
})

describe('kv_cache', () => {
  it('keeps entries without expiry and hides expired ones', async () => {
    const now = Date.now()
    await db.insert(kvCache).values([
      { key: 'kv-test:never', value: 'a', expiresAt: null },
      { key: 'kv-test:later', value: 'b', expiresAt: new Date(now + 60_000) },
      { key: 'kv-test:expired', value: 'c', expiresAt: new Date(now - 1) },
    ])
    const rows = await db
      .select({ key: kvCache.key })
      .from(kvCache)
      .where(or(isNull(kvCache.expiresAt), gt(kvCache.expiresAt, new Date(now))))
    const keys = rows.map((r) => r.key).filter((k) => k.startsWith('kv-test:'))
    expect(keys.sort()).toEqual(['kv-test:later', 'kv-test:never'])
  })
})

describe('sync_snapshots', () => {
  it("stores the client's time and leaves an upload unfinished until completed", async () => {
    const clientTime = new Date(Date.UTC(2026, 10, 5, 7, 30, 0))
    const snapshot = {
      uploadId: '00000000-0000-4000-8000-000000000001',
      slug: 'ung-dung-thu',
      deviceId: 'device-a',
      size: 10,
      checksum: 'f'.repeat(64),
      chunkCount: 1,
      createdAt: clientTime,
    }
    const [row] = await db.insert(syncSnapshots).values(snapshot).returning()
    expect(row).toMatchObject({ createdAt: clientTime, completedAt: null, baseVersion: null })
    expect(Number.isInteger(row?.id)).toBe(true)
    expect(row?.receivedAt).toBeInstanceOf(Date)
    // One row per upload: a retried first chunk cannot start a second snapshot.
    await expect(db.insert(syncSnapshots).values(snapshot)).rejects.toThrow()
  })
})
