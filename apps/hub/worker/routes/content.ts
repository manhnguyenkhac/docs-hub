import {
  type CommitResponse,
  checkSiteFiles,
  excludedNames,
  keptExclusions,
  type PageMeta,
  type PageMetaResponse,
  RestoreSchema,
  type SiteFile,
  UpdateMetaSchema,
  type VersionsResponse,
} from '@docs-hub/shared'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth/middleware.ts'
import { MAX_PAGE_JSON_BYTES } from '../catalog/content-repo.ts'
import { parsePageMeta } from '../catalog/reconcile.ts'
import { heldExclusions } from '../catalog/sync-exclude.ts'
import { hubCommitMessage } from '../content/commit-message.ts'
import { commitPage, pageJsonEntry } from '../content/commit-page.ts'
import { type ContentDeps, defaultContentDeps, openContent } from '../content/deps.ts'
import { ContentError, contentErrorHandler } from '../content/errors.ts'
import type { PageFolder, PageRepo } from '../content/page-repo.ts'
import { gitSha, jsonBody, pageSlug } from '../content/request.ts'
import { listVersions } from '../content/versions.ts'

// Page metadata, versions, files and restore (T4.3–T4.6; contract in @docs-hub/shared versions.ts).

const PageNumber = z.coerce.number().int().min(1).max(10_000).default(1)

async function siteFiles(repo: PageRepo, siteTree: string | null): Promise<SiteFile[]> {
  if (!siteTree) return []
  const listing = await repo.listTree(siteTree)
  if (!listing) throw new ContentError('invalid_site', { problems: [{ code: 'too_many_files' }] })
  return listing.tree.filter(({ type }) => type === 'blob').map(({ path, size }) => ({ path, size: size ?? 0 }))
}

/**
 * The rules for `site/` that depend on page.json, checked only when one of the fields they read changes. Turning sync off
 * breaks none of them, and has to work for a page with any problem: the owner may have to stop an upload.
 */
async function checkSiteRules(repo: PageRepo, meta: PageMeta, current: PageFolder, before: PageMeta | null) {
  if (before && before.entry === meta.entry && before.spa === meta.spa && (before.sync || !meta.sync)) return
  const problems = checkSiteFiles(await siteFiles(repo, current.siteTree), meta)
  if (problems.length > 0) throw new ContentError('invalid_site', { problems })
}

export function contentRoutes(deps: ContentDeps = defaultContentDeps) {
  const app = new Hono<AppEnv>()
  app.onError(contentErrorHandler)

  app.get('/:slug/meta', async (c) => {
    const slug = pageSlug(c.req.param('slug'))
    const { db, repo } = openContent(deps, c.env)
    const { commit } = await repo.tip()
    const [folder, text, held] = await Promise.all([
      repo.pageFolder(commit, slug),
      repo.readPageJson(commit, slug),
      heldExclusions(db, [slug]).then((pages) => pages.get(slug)),
    ])
    if (!folder) throw new ContentError('page_not_found')
    const meta = parsePageMeta(text)
    if (!meta) throw new ContentError('invalid_meta')
    const names = excludedNames(meta.syncExclude)
    const missingExclusions = keptExclusions(held?.names ?? [], { sync: meta.sync, names })
    return c.json<PageMetaResponse>({
      meta,
      ...(missingExclusions.length > 0 && { missingExclusions }),
      ...(names.length > 0 && !held?.names && { isListUnknown: true }),
      ...(held?.copies && { hasCopies: true }),
      commit,
      tree: folder.tree,
    })
  })

  app.put('/:slug/meta', async (c) => {
    const slug = pageSlug(c.req.param('slug'))
    const { meta, baseTree, customerChange, customer, deleteCopiesFor } = await jsonBody(
      c.req.raw,
      UpdateMetaSchema,
      MAX_PAGE_JSON_BYTES,
    )
    const { db, repo } = openContent(deps, c.env)
    const committed = await commitPage(
      db,
      repo,
      {
        slug,
        meta,
        message: hubCommitMessage('meta', slug, meta.title),
        customerChange,
        customer,
        deleteCopiesFor,
        check(current) {
          if (!current) throw new ContentError('page_not_found')
          if (current.tree !== baseTree) throw new ContentError('page_changed')
        },
        async entries(current, _tip, before, written) {
          if (current) await checkSiteRules(repo, written, current, before)
          return [pageJsonEntry(slug, written)]
        },
      },
      deps.now(),
    )
    return c.json<CommitResponse>(committed)
  })

  app.get('/:slug/versions', async (c) => {
    const slug = pageSlug(c.req.param('slug'))
    const page = PageNumber.safeParse(c.req.query('page'))
    if (!page.success) throw new ContentError('bad_request')
    const { db, repo } = openContent(deps, c.env)
    const body = await listVersions(db, repo, slug, page.data)
    if (page.data === 1 && body.versions.length === 0) throw new ContentError('page_not_found')
    return c.json<VersionsResponse>(body)
  })

  app.get('/:slug/versions/:commit/files', async (c) => {
    const slug = pageSlug(c.req.param('slug'))
    const commit = gitSha(c.req.param('commit'), 'version_not_found')
    const { repo } = openContent(deps, c.env)
    const folder = await repo.pageFolder(commit, slug)
    if (!folder) throw new ContentError('version_not_found')
    const listing = await repo.readTree(folder.tree)
    return new Response(listing.body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } })
  })

  app.post('/:slug/restore', async (c) => {
    const slug = pageSlug(c.req.param('slug'))
    const {
      commit: version,
      customerChange,
      customer,
      deleteCopiesFor,
    } = await jsonBody(c.req.raw, RestoreSchema, MAX_PAGE_JSON_BYTES)
    const { db, repo } = openContent(deps, c.env)
    const [old, text] = await Promise.all([repo.pageFolder(version, slug), repo.readPageJson(version, slug)])
    if (!old) throw new ContentError('version_not_found')
    // Such a version could never be deployed.
    const meta = parsePageMeta(text)
    if (!meta) throw new ContentError('invalid_version')
    const committed = await commitPage(
      db,
      repo,
      {
        slug,
        meta,
        message: hubCommitMessage('restore', slug, `về bản ${version.slice(0, 7)}`),
        customerChange,
        customer,
        deleteCopiesFor,
        isRestore: true,
        check(current) {
          if (current?.tree === old.tree) throw new ContentError('already_current')
        },
        async entries(current, tip, _before, written) {
          // GitHub also answers for commits of other branches, which were never a version of the page.
          if (!(await repo.isAncestor(version, tip))) throw new ContentError('version_not_found')
          // Names have joined `syncExclude` since that version: they stay.
          const pageJson = { ...pageJsonEntry(slug, written), path: 'page.json' }
          const sha = written === meta ? old.tree : await repo.createTree([pageJson], old.tree)
          if (sha === current?.tree) throw new ContentError('already_current')
          return [{ path: `pages/${slug}`, mode: '040000', type: 'tree', sha }]
        },
      },
      deps.now(),
    )
    return c.json<CommitResponse>(committed)
  })

  return app
}

/** GET /api/blobs/:sha. */
export function blobRoutes(deps: ContentDeps = defaultContentDeps) {
  const app = new Hono<AppEnv>()
  app.onError(contentErrorHandler)

  app.get('/:sha', async (c) => {
    const sha = gitSha(c.req.param('sha'), 'blob_not_found')
    const blob = await openContent(deps, c.env).repo.readBlob(sha)
    if (!blob) throw new ContentError('blob_not_found')
    // Page content on the hub's own origin: whatever it is and whatever GitHub calls it, a browser may only save it.
    return new Response(blob.body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  })

  return app
}
