// /__hub/sync/*: the data sync of a page, for its owner only (docs/ARCHITECTURE.md §4.6, T5.2). The contract with the
// page script sync.js is ../sync-protocol.ts.
import {
  SYNC_EXCLUDE_CHANGED_STATUS,
  SYNC_KEEP_SNAPSHOTS,
  SYNC_MARKER_HEADER,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
  type SyncSnapshotInfo,
  type SyncStateResponse,
} from '../sync-protocol.ts'
import { json, methodNotAllowed, notFound, plainText } from './responses.ts'
import { infoOf, inKeepOrder, readChunk, readSnapshots, type SnapshotRow } from './sync-store.ts'
import { requireOwner, type Visit } from './visit.ts'

/**
 * False for anything but the page's own script. Every page shares the site pages.dev, so a sibling page's request
 * carries the owner's cookie; it cannot send the marker header without a CORS preflight, which the gate never grants.
 */
function isFromPage(request: Request): boolean {
  const site = request.headers.get('Sec-Fetch-Site')
  return request.headers.get(SYNC_MARKER_HEADER) === '1' && (site === null || site === 'same-origin')
}

export async function handleSync(visit: Visit): Promise<Response> {
  const { request, url, config } = visit
  const refusal = requireOwner(visit)
  if (refusal) return refusal
  if (!isFromPage(request)) return json(403, { v: 1, error: 'cross_site' })
  const route = `${request.method} ${url.pathname}`
  if (route === `GET ${SYNC_STATE_PATH}`) return handleState(visit)
  if (route === `GET ${SYNC_SNAPSHOT_PATH}`) return handleDownload(visit)
  if (route === `POST ${SYNC_SNAPSHOT_PATH}`) {
    // Loaded on the first upload only: it brings zod, which no other request should pay for.
    const { handleUpload } = await import('./sync-upload.ts')
    return handleUpload(visit)
  }
  return methodNotAllowed(request, config.hubOrigin, url.pathname === SYNC_STATE_PATH ? 'GET' : 'GET, POST')
}

/**
 * The latest snapshot and the others in the order they are kept: never more than the protocol says, or sync.js turns
 * itself off. One more can be stored, because the snapshot being backed up is not deleted. It is left out when nothing
 * else keeps it, and so is the oldest one when the backup has ended and the page has not uploaded since.
 */
function historyOf(complete: SnapshotRow[]): SyncSnapshotInfo[] {
  const [latest, ...others] = complete
  const isOnlyForBackup = (backup: SnapshotRow) =>
    backup.inBackup &&
    (complete.length > SYNC_KEEP_SNAPSHOTS + 1 || inKeepOrder(complete).indexOf(backup) >= SYNC_KEEP_SNAPSHOTS)
  const listed = inKeepOrder(others.filter((row) => !isOnlyForBackup(row))).slice(0, SYNC_KEEP_SNAPSHOTS)
  return complete.filter((row) => row === latest || listed.includes(row)).map(infoOf)
}

async function handleState({ request, url, config, db, slug, now }: Visit): Promise<Response> {
  const page = await readSnapshots(db, slug)
  if (!page) return notFound(request, config.hubOrigin)
  if ((url.searchParams.get('exclude') ?? '') !== page.exclude)
    return json(SYNC_EXCLUDE_CHANGED_STATUS, { v: 1, error: 'exclude_changed' })
  const history = historyOf(page.complete)
  const state: SyncStateResponse = {
    v: 1,
    enabled: true,
    now,
    slug,
    hubUrl: config.hubOrigin,
    reset: page.reset,
    latest: history[0] ?? null,
    history,
  }
  return json(200, state)
}

async function handleDownload({ request, url, config, db, slug }: Visit): Promise<Response> {
  const id = url.searchParams.get('id') ?? ''
  const idx = url.searchParams.get('idx') ?? ''
  if (!/^[1-9]\d{0,14}$/.test(id) || !/^(0|[1-9]\d{0,2})$/.test(idx)) return json(400, { v: 1, error: 'bad_query' })
  const text = await readChunk(db, slug, Number(id), Number(idx))
  return text === null ? notFound(request, config.hubOrigin) : plainText(text)
}
