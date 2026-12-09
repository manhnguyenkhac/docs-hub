import { env } from 'cloudflare:workers'
import {
  accessLog,
  apiTokens,
  createDb,
  desc,
  eq,
  getTableConfig,
  gt,
  isNull,
  kvCache,
  or,
  pageAccess,
  pages,
  pageVersions,
  rateLimits,
  schema,
  shareLinks,
  sql,
  syncChunks,
  syncSnapshots,
  usedGrants,
  webhookDeliveries,
} from '@docs-hub/db'
import { describe, expect, it } from 'vitest'

// The D1 state lives as long as the pool worker's Miniflare (no per-test rollback), so every test uses its own slug.
const db = createDb(env.DB)
// The schema module exports tables only; the cast keeps the loop simple (the hub does not import drizzle-orm itself).
const tables = Object.values(schema) as Parameters<typeof getTableConfig>[0][]

type ColumnInfo = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }
type IndexInfo = { name: string; unique: number; origin: string }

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
    expect(names).toEqual(tables.map((t) => getTableConfig(t).name).sort())
  })

  // Guards against editing schema.ts without regenerating the checked-in migration (`npm run db:generate`).
  it('matches every Drizzle column: type, NOT NULL, default, primary key, AUTOINCREMENT', async () => {
    for (const table of tables) {
      const { name, columns, primaryKeys } = getTableConfig(table)
      const { results } = await env.DB.prepare(`PRAGMA table_info("${name}")`).all<ColumnInfo>()
      const compositePk = primaryKeys[0]?.columns.map((c) => c.name) ?? []
      const actual = results.map((r) => ({
        name: r.name,
        type: r.type.toLowerCase(),
        notNull: r.notnull === 1,
        hasDefault: r.dflt_value !== null,
        pk: r.pk,
      }))
      const expected = columns.map((c) => ({
        name: c.name,
        type: c.getSQLType().toLowerCase(),
        // SQLite reports a single-column INTEGER PRIMARY KEY as NOT NULL only when the DDL says so; Drizzle always does.
        notNull: c.notNull,
        hasDefault: c.default !== undefined,
        pk: c.primary ? 1 : compositePk.indexOf(c.name) + 1,
      }))
      const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
      expect(actual.sort(byName), name).toEqual(expected.sort(byName))

      const ddl = await env.DB.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?')
        .bind('table', name)
        .first<{ sql: string }>()
      const autoIncrement = columns.some((c) => 'autoIncrement' in c && c.autoIncrement === true)
      expect(/AUTOINCREMENT/i.test(ddl?.sql ?? ''), `${name} AUTOINCREMENT`).toBe(autoIncrement)
    }
  })

  it('matches every Drizzle index and unique column', async () => {
    for (const table of tables) {
      const { name, columns, indexes } = getTableConfig(table)
      const { results } = await env.DB.prepare(`PRAGMA index_list("${name}")`).all<IndexInfo>()
      const actual = []
      for (const index of results.filter((i) => i.origin !== 'pk')) {
        const cols = await env.DB.prepare(`PRAGMA index_info("${index.name}")`).all<{ seqno: number; name: string }>()
        const names = cols.results.sort((a, b) => a.seqno - b.seqno).map((c) => c.name)
        actual.push({ name: index.name, unique: index.unique === 1, columns: names })
      }
      const expected = [
        ...indexes.map((i) => ({
          name: i.config.name,
          unique: i.config.unique,
          columns: i.config.columns.map((c) => ('name' in c ? c.name : String(c))),
        })),
        ...columns
          .filter((c) => c.isUnique)
          .map((c) => ({ name: c.uniqueName ?? '', unique: true, columns: [c.name] })),
      ]
      const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
      expect(actual.sort(byName), name).toEqual(expected.sort(byName))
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
    const past = new Date(Date.now() - 60_000)
    await db.insert(pages).values({ ...newPage(slug), updatedAt: past })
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
    // $onUpdate sets updated_at on every update; without it the row would keep the past value.
    expect(after?.updatedAt.getTime()).toBeGreaterThan(past.getTime())
    expect(Math.abs(Date.now() - (after?.updatedAt.getTime() ?? 0))).toBeLessThan(10_000)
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
    // No foreign keys between domain tables (D-41): the access rule and the history stay. The page-delete flow (T2.4)
    // must therefore reset the slug's access rule, share links and snapshots itself (D-41, slug reuse rule).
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

describe('page_versions ids', () => {
  it('never reuses the id of a deleted version', async () => {
    const slug = 'phien-ban-id'
    const [first] = await db
      .insert(pageVersions)
      .values({ slug, commitSha: '6'.repeat(40), source: 'hub' })
      .returning()
    const deletedId = first?.id ?? -1
    await db.delete(pageVersions).where(eq(pageVersions.id, deletedId))
    const [next] = await db
      .insert(pageVersions)
      .values({ slug, commitSha: '7'.repeat(40), source: 'hub' })
      .returning()
    expect(next?.id).toBeGreaterThan(deletedId)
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

const snapshotOf = (slug: string, uploadId: string) => ({
  uploadId,
  slug,
  deviceId: 'device-a',
  size: 10,
  checksum: 'f'.repeat(64),
  chunkCount: 1,
  createdAt: new Date(Date.UTC(2026, 10, 5, 7, 30, 0)),
})

describe('sync_snapshots', () => {
  it("stores the client's time and leaves an upload unfinished until completed", async () => {
    const snapshot = snapshotOf('ung-dung-thu', '00000000-0000-4000-8000-000000000001')
    const [row] = await db.insert(syncSnapshots).values(snapshot).returning()
    expect(row).toMatchObject({ createdAt: snapshot.createdAt, completedAt: null, baseVersion: null })
    expect(Number.isInteger(row?.id)).toBe(true)
    expect(row?.receivedAt).toBeInstanceOf(Date)
    // One row per upload: a retried first chunk cannot start a second snapshot.
    await expect(db.insert(syncSnapshots).values(snapshot)).rejects.toThrow()
  })

  it('scopes upload_id to the page, so another page cannot claim it', async () => {
    const uploadId = '00000000-0000-4000-8000-000000000002'
    await db.insert(syncSnapshots).values(snapshotOf('ung-dung-a', uploadId))
    await db.insert(syncSnapshots).values(snapshotOf('ung-dung-b', uploadId))
    const rows = await db.select().from(syncSnapshots).where(eq(syncSnapshots.uploadId, uploadId))
    expect(rows.map((r) => r.slug).sort()).toEqual(['ung-dung-a', 'ung-dung-b'])
  })

  it('never reuses the id of a deleted snapshot', async () => {
    const slug = 'ung-dung-xoa'
    const [first] = await db
      .insert(syncSnapshots)
      .values(snapshotOf(slug, '00000000-0000-4000-8000-000000000003'))
      .returning()
    const deletedId = first?.id ?? -1
    await db.delete(syncSnapshots).where(eq(syncSnapshots.id, deletedId))
    const [next] = await db
      .insert(syncSnapshots)
      .values(snapshotOf(slug, '00000000-0000-4000-8000-000000000004'))
      .returning()
    expect(next?.id).toBeGreaterThan(deletedId)
  })
})

describe('sync_chunks', () => {
  it('keeps one chunk per (snapshot, idx)', async () => {
    await db.insert(syncChunks).values([
      { snapshotId: 9001, idx: 0, data: 'a' },
      { snapshotId: 9001, idx: 1, data: 'b' },
      { snapshotId: 9002, idx: 0, data: 'c' },
    ])
    await expect(db.insert(syncChunks).values({ snapshotId: 9001, idx: 1, data: 'd' })).rejects.toThrow()
  })
})

describe('gate tables', () => {
  const future = () => new Date(Date.now() + 3_600_000)

  it('rejects a duplicate share link token hash', async () => {
    const tokenHash = 'e'.repeat(64)
    await db.insert(shareLinks).values({ slug: 'chia-se-a', tokenHash, expiresAt: future() })
    await expect(db.insert(shareLinks).values({ slug: 'chia-se-b', tokenHash, expiresAt: future() })).rejects.toThrow()
  })

  it('accepts an owner grant jti only once', async () => {
    const grant = { jti: 'jti-mot-lan', expiresAt: future() }
    await db.insert(usedGrants).values(grant)
    await expect(db.insert(usedGrants).values(grant)).rejects.toThrow()
  })

  it('keeps one counter per rate limit key', async () => {
    const key = 'pw:gioi-han:ip-thu'
    const bump = () =>
      db
        .insert(rateLimits)
        .values({ key, windowStart: new Date(), count: 1 })
        .onConflictDoUpdate({ target: rateLimits.key, set: { count: sql`${rateLimits.count} + 1` } })
    await bump()
    await bump()
    const rows = await db.select().from(rateLimits).where(eq(rateLimits.key, key))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.count).toBe(2)
  })

  it('stamps access log entries with the current time', async () => {
    const [row] = await db.insert(accessLog).values({ slug: 'nhat-ky-thu', kind: 'denied', path: '/' }).returning()
    expect(row?.at).toBeInstanceOf(Date)
    expect(Math.abs(Date.now() - (row?.at.getTime() ?? 0))).toBeLessThan(10_000)
  })
})

describe('api_tokens', () => {
  it('round-trips scopes as JSON and rejects a duplicate token hash', async () => {
    const tokenHash = 'd'.repeat(64)
    const [row] = await db
      .insert(apiTokens)
      .values({ name: 'cli', tokenHash, scopes: ['pages:write', 'sync:import'] })
      .returning()
    expect(row?.scopes).toEqual(['pages:write', 'sync:import'])
    const raw = await env.DB.prepare('SELECT scopes FROM api_tokens WHERE id = ?')
      .bind(row?.id ?? -1)
      .first<{ scopes: string }>()
    expect(raw?.scopes).toBe('["pages:write","sync:import"]')
    await expect(db.insert(apiTokens).values({ name: 'ci', tokenHash, scopes: [] })).rejects.toThrow()
  })
})

describe('webhook_deliveries', () => {
  it('records a delivery once, so a redelivery is skipped', async () => {
    const delivery = { deliveryId: 'giao-hang-1', event: 'push', status: 'done' }
    const first = await db.insert(webhookDeliveries).values(delivery).onConflictDoNothing().returning()
    const again = await db.insert(webhookDeliveries).values(delivery).onConflictDoNothing().returning()
    expect(first).toHaveLength(1)
    expect(again).toHaveLength(0)
    await expect(db.insert(webhookDeliveries).values(delivery)).rejects.toThrow()
  })
})
