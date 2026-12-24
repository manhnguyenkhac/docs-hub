import {
  appBuildText,
  type BlobResponse,
  type CommitResponse,
  checkSiteFiles,
  PUBLISH_MAX_BLOB_BODY_BYTES,
  PublishCommitSchema,
} from '@docs-hub/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { hubCommitMessage } from '../content/commit-message.ts'
import { commitPage, pageJsonEntry } from '../content/commit-page.ts'
import { type ContentDeps, defaultContentDeps, openContent } from '../content/deps.ts'
import { ContentError, contentErrorHandler } from '../content/errors.ts'
import { isRefused } from '../content/page-repo.ts'
import { jsonBody } from '../content/request.ts'

// Publishing from the hub, the CLI and the MCP server (T4.2; contract in @docs-hub/shared publish.ts): the files go up
// one request each, then one commit puts them in place of the page's old `site/`.

/** PUBLISH_MAX_FILES files with paths of ordinary length; parsing more would not fit the CPU budget. */
const MAX_COMMIT_BODY_BYTES = 256 * 1024

/** Content-Length of an upload; a client that does not send one could only be capped by counting every chunk. */
function blobLength(request: Request): number {
  if (!/^application\/json\s*(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new ContentError('unsupported_media_type')
  }
  const declared = request.headers.get('content-length') ?? ''
  if (!/^\d+$/.test(declared)) throw new ContentError('length_required')
  if (Number(declared) > PUBLISH_MAX_BLOB_BODY_BYTES) throw new ContentError('payload_too_large')
  return Number(declared)
}

export function publishRoutes(deps: ContentDeps = defaultContentDeps) {
  const app = new Hono<AppEnv>()
  app.onError(contentErrorHandler)

  app.post('/blobs', async (c) => {
    const { body } = c.req.raw
    const length = blobLength(c.req.raw)
    if (!body) throw new ContentError('bad_request')
    // The Worker never looks inside: GitHub refuses what is not a blob. Every failure is a 5xx or 429, which the client
    // sends again; that also covers a token revoked meanwhile, which a streamed request cannot retry itself.
    const sha = await openContent(deps, c.env).repo.uploadBlob(body, length)
    return c.json<BlobResponse>({ sha })
  })

  app.post('/commit', async (c) => {
    const body = await jsonBody(c.req.raw, PublishCommitSchema, MAX_COMMIT_BODY_BYTES)
    const { slug, meta, files, baseTree, note, customerChange, customer, deleteCopiesFor, appCommit } = body
    // What the owner publishes in the hub is never an app build. This header alone decides who asks (requireOwner).
    if (appCommit && c.req.header('authorization') === undefined) throw new ContentError('bad_request')
    const problems = checkSiteFiles(files, meta)
    if (problems.length > 0) throw new ContentError('invalid_site', { problems })

    const { db, repo } = openContent(deps, c.env)
    const committed = await commitPage(
      db,
      repo,
      {
        slug,
        meta,
        message: appCommit
          ? hubCommitMessage('publish', slug, appBuildText(appCommit, note), appCommit)
          : hubCommitMessage('publish', slug, note || meta.title),
        customerChange,
        customer,
        deleteCopiesFor,
        check(current) {
          if (baseTree === null && current) throw new ContentError('slug_taken')
          if (baseTree !== null && !current) throw new ContentError('page_not_found')
          if (baseTree !== null && current?.tree !== baseTree) throw new ContentError('page_changed')
        },
        async entries(_current, _tip, _before, written) {
          const site = files.map(({ path, sha }) => ({ path, mode: '100644', type: 'blob', sha }) as const)
          try {
            // Made from nothing, so files of the old version that are not listed are gone.
            const sha = await repo.createTree(site)
            return [pageJsonEntry(slug, written), { path: `pages/${slug}/site`, mode: '040000', type: 'tree', sha }]
          } catch (error) {
            // The paths were checked above: what is left to refuse is a blob the repo does not have.
            throw isRefused(error) ? new ContentError('unknown_blob') : error
          }
        },
      },
      deps.now(),
    )
    return c.json<CommitResponse>(committed)
  })

  return app
}
