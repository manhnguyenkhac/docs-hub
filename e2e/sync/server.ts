// Test double of a synced page and the gate's /__hub/sync/* endpoints, following the contract in
// apps/gate/src/sync-protocol.ts (docs/ARCHITECTURE.md §4.6). Here every test has an empty history of its own and can
// see each request; e2e/gate.spec.ts runs the main cases on the real gate.
// Run directly with Node's type stripping: node e2e/sync/server.ts [port]. Loopback only, no dependencies.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { injectSyncScript, SYNC_SCRIPT_TAG, syncScriptTag } from '../../apps/gate/src/build/html.ts'
import {
  SYNC_CHUNK_MAX_BYTES,
  SYNC_DEVICE_ID_PATTERN,
  SYNC_EXCLUDE_CHANGED_STATUS,
  SYNC_KEEP_SNAPSHOTS,
  SYNC_KEEP_UNEDITED,
  SYNC_MARKER_HEADER,
  SYNC_MAX_CHUNKS,
  SYNC_MAX_PAYLOAD_BYTES,
  SYNC_META_HEADER,
  SYNC_PUSH_REASONS,
  SYNC_SCRIPT_PATH,
  SYNC_SNAPSHOT_PATH,
  SYNC_STATE_PATH,
  type SyncSnapshotInfo,
  type SyncStateResponse,
  type SyncUploadMeta,
  type SyncUploadResponse,
} from '../../apps/gate/src/sync-protocol.ts'
import { excludedNames, excludeFingerprint } from '../../packages/shared/src/sync-exclude.ts'
import {
  E2E_HUB_URL,
  E2E_PAGE_EXCLUDE,
  E2E_SLUG,
  SYNC_E2E_PORT,
  TEST_COOKIE,
  TEST_ROLES,
  type TestRole,
} from './constants.ts'

const ROOT = path.resolve(import.meta.dirname, '../..')
const FILES = {
  index: path.join(ROOT, 'e2e/fixtures/sync-app/index.html'),
  app: path.join(ROOT, 'e2e/fixtures/sync-app/app.js'),
  syncScript: path.join(ROOT, 'apps/gate/dist/client/sync.js'),
  codec: path.join(ROOT, 'apps/gate/src/client/codec.ts'),
}

interface LoggedRequest {
  method: string
  path: string
  status: number
  marker: boolean
  meta?: SyncUploadMeta
  bytes: number
}

interface StoredSnapshot {
  id: number
  /** `created_at` as the gate stores it: the client's value, capped as sync-protocol.ts says. */
  createdAt: number
  edited: boolean
  meta: SyncUploadMeta
  chunks: Buffer[]
}

interface Namespace {
  requests: LoggedRequest[]
  uploads: Map<string, { meta: SyncUploadMeta; chunks: Buffer[] }>
  /** Completed snapshots, oldest upload (lowest id) first. */
  snapshots: StoredSnapshot[]
  /** The page's reset marker (SyncStateResponse.reset). */
  reset: number
  /** Fingerprint of the list the hub knows: that of the page served last, until the hub has got another one. */
  exclude: string
  isExcludeFixed: boolean
}

const namespaces = new Map<string, Namespace>()
let nextId = 1

function namespaceOf(testId: string): Namespace {
  let ns = namespaces.get(testId)
  if (!ns) {
    ns = { requests: [], uploads: new Map(), snapshots: [], reset: 0, exclude: '', isExcludeFixed: false }
    namespaces.set(testId, ns)
  }
  return ns
}

function sessionOf(req: IncomingMessage): { role: TestRole; testId: string } | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=')
    if (name !== TEST_COOKIE || !value) continue
    const [role, testId] = value.split('.')
    if (TEST_ROLES.includes(role as TestRole) && testId && /^[\w-]{1,64}$/.test(testId)) {
      return { role: role as TestRole, testId }
    }
  }
  return null
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const isHex64 = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const isCount = (value: unknown, min: number, max: number) =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

function parseMeta(header: string | string[] | undefined): SyncUploadMeta | null {
  if (typeof header !== 'string') return null
  let meta: Record<string, unknown>
  try {
    meta = JSON.parse(header) as Record<string, unknown>
  } catch {
    return null
  }
  const ok =
    typeof meta === 'object' &&
    meta !== null &&
    meta.v === 1 &&
    typeof meta.upload === 'string' &&
    /^[\w-]{1,64}$/.test(meta.upload) &&
    isCount(meta.count, 1, SYNC_MAX_CHUNKS) &&
    isCount(meta.idx, 0, (meta.count as number) - 1) &&
    isCount(meta.size, 1, SYNC_MAX_PAYLOAD_BYTES) &&
    isHex64(meta.checksum) &&
    isCount(meta.chunkSize, 1, SYNC_CHUNK_MAX_BYTES) &&
    isHex64(meta.chunkChecksum) &&
    typeof meta.deviceId === 'string' &&
    SYNC_DEVICE_ID_PATTERN.test(meta.deviceId) &&
    (meta.baseVersion === null || isCount(meta.baseVersion, 1, Number.MAX_SAFE_INTEGER)) &&
    isCount(meta.createdAt, 0, Number.MAX_SAFE_INTEGER) &&
    typeof meta.edited === 'boolean' &&
    isCount(meta.reset, 0, Number.MAX_SAFE_INTEGER) &&
    (meta.exclude === undefined || (typeof meta.exclude === 'string' && /^[0-9a-f]{16}$/.test(meta.exclude))) &&
    SYNC_PUSH_REASONS.includes(meta.reason as SyncUploadMeta['reason'])
  return ok ? (meta as unknown as SyncUploadMeta) : null
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    size += (part as Buffer).byteLength
    if (size > limit) return null
    parts.push(part as Buffer)
  }
  return Buffer.concat(parts)
}

function send(res: ServerResponse, status: number, body: string | Buffer, type = 'application/json'): number {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(body)
  return status
}

const json = (res: ServerResponse, status: number, body: unknown) => send(res, status, JSON.stringify(body))

async function sendFile(res: ServerResponse, file: string, type: string, hint?: string): Promise<number> {
  try {
    return send(res, 200, await readFile(file), type)
  } catch {
    return send(res, 500, hint ?? 'missing file', 'text/plain; charset=utf-8')
  }
}

function utf8Ok(chunk: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(chunk)
    return true
  } catch {
    return false
  }
}

/** ORDER BY created_at DESC, id DESC: the first one is the latest (sync-protocol.ts). */
const inOrder = (ns: Namespace) => ns.snapshots.toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)

const infoOf = ({ id, createdAt, meta, chunks }: StoredSnapshot): SyncSnapshotInfo => ({
  id,
  createdAt,
  checksum: meta.checksum,
  size: meta.size,
  chunks: chunks.length,
  deviceId: meta.deviceId,
  baseVersion: meta.baseVersion,
})

const refuseOtherList = (res: ServerResponse) =>
  json(res, SYNC_EXCLUDE_CHANGED_STATUS, { v: 1, error: 'exclude_changed' })

function handleState(res: ServerResponse, role: TestRole, ns: Namespace, query: URLSearchParams): number {
  if (role === 'viewer') return json(res, 403, { v: 1, enabled: false })
  if (role === 'missing') return send(res, 404, 'Not found', 'text/plain; charset=utf-8')
  if ((query.get('exclude') ?? '') !== ns.exclude) return refuseOtherList(res)
  const history = inOrder(ns).map(infoOf)
  const body: SyncStateResponse = {
    v: 1,
    enabled: true,
    now: Date.now(),
    slug: E2E_SLUG,
    hubUrl: E2E_HUB_URL,
    reset: ns.reset,
    latest: history[0] ?? null,
    history,
  }
  return json(res, 200, body)
}

function handleDownload(res: ServerResponse, role: TestRole, ns: Namespace, query: URLSearchParams): number {
  if (role === 'viewer') return json(res, 403, { v: 1 })
  if (role === 'missing') return send(res, 404, 'Not found', 'text/plain; charset=utf-8')
  const [id, idx] = [query.get('id') ?? '', query.get('idx') ?? '']
  if (!/^[1-9]\d{0,14}$/.test(id) || !/^\d{1,3}$/.test(idx)) return json(res, 400, { v: 1, error: 'bad query' })
  const chunk = ns.snapshots.find((s) => s.id === Number(id))?.chunks[Number(idx)]
  if (!chunk) return json(res, 404, { v: 1, error: 'unknown snapshot or chunk' })
  return send(res, 200, chunk, 'text/plain;charset=UTF-8')
}

// Checks only what the real gate can check within 10 ms CPU: each chunk's size, SHA-256 and UTF-8, the order and
// the total size. The whole-payload checksum is used for dedup only (the test route below verifies it).
async function handleSnapshot(
  req: IncomingMessage,
  res: ServerResponse,
  role: TestRole,
  ns: Namespace,
  meta: SyncUploadMeta | null,
): Promise<number> {
  if (role === 'viewer') return json(res, 403, { v: 1 })
  if (role === 'missing') return send(res, 404, 'Not found', 'text/plain; charset=utf-8')
  if (role === 'broken') return json(res, 500, { v: 1, error: 'broken on purpose' })
  if (!meta) return json(res, 400, { v: 1, error: 'bad meta' })
  const body = await readBody(req, SYNC_CHUNK_MAX_BYTES)
  if (!body) return json(res, 413, { v: 1, error: 'chunk too large' })
  if (body.byteLength !== meta.chunkSize || sha256(body) !== meta.chunkChecksum || !utf8Ok(body)) {
    return json(res, 400, { v: 1, error: 'bad chunk' })
  }
  if ((meta.exclude ?? '') !== ns.exclude) return refuseOtherList(res)
  if (meta.reset < ns.reset) return json(res, 409, { v: 1, error: 'page_reset' })
  let upload = ns.uploads.get(meta.upload)
  if (meta.idx === 0) {
    upload = { meta, chunks: [] }
    ns.uploads.set(meta.upload, upload)
  }
  if (
    !upload ||
    upload.chunks.length !== meta.idx ||
    upload.meta.count !== meta.count ||
    upload.meta.checksum !== meta.checksum ||
    upload.meta.size !== meta.size
  ) {
    return json(res, 409, { v: 1, error: 'chunk out of order' })
  }
  upload.chunks.push(body)
  if (meta.idx < meta.count - 1) return json(res, 202, { v: 1, received: meta.idx })
  ns.uploads.delete(meta.upload)
  const total = upload.chunks.reduce((n, c) => n + c.byteLength, 0)
  if (total !== meta.size) return json(res, 400, { v: 1, error: 'size mismatch' })
  const { edited } = upload.meta
  const previous = inOrder(ns)[0]
  const above = (previous?.createdAt ?? 0) + 1
  const cap = Math.max(Date.now(), above)
  if (previous?.meta.checksum === meta.checksum) {
    if (edited) {
      previous.edited = true
      previous.createdAt = Math.max(previous.createdAt, Math.min(upload.meta.createdAt, cap))
    }
    return json(res, 200, { v: 1, id: previous.id, duplicate: true } satisfies SyncUploadResponse)
  }
  const id = nextId++
  const stored: StoredSnapshot = {
    id,
    createdAt: Math.min(upload.meta.createdAt, cap),
    edited,
    meta: upload.meta,
    chunks: upload.chunks,
  }
  const before = previous ? infoOf(previous) : null
  ns.snapshots.push(stored)
  // Kept: the one just stored, the newest few without a change by the owner, those with one, then the newest uploads;
  // and always the latest one. No backup runs here, so there is no third snapshot to keep, and `history` has at most
  // SYNC_KEEP_SNAPSHOTS + 1 entries.
  const latest = inOrder(ns)[0]
  const reserved = ns.snapshots
    .filter((s) => !s.edited)
    .toSorted((a, b) => b.id - a.id)
    .slice(0, SYNC_KEEP_UNEDITED)
  const rank = (s: StoredSnapshot) => [Number(s === stored), reserved.includes(s) ? 2 : Number(s.edited), s.id] as const
  const kept = ns.snapshots
    .toSorted((a, b) => {
      const [x, y] = [rank(a), rank(b)]
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
    })
    .slice(0, SYNC_KEEP_SNAPSHOTS)
  ns.snapshots = ns.snapshots.filter((s) => kept.includes(s) || s === latest)
  return json(res, 201, { v: 1, id, previous: before } satisfies SyncUploadResponse)
}

/**
 * What the owner does in the hub: makes an older snapshot the latest again, changes the page so that it is reset, or
 * publishes a version with a list of what is never uploaded, whose deploy has not finished.
 */
async function handleHub(res: ServerResponse, ns: Namespace, action: string, id: number): Promise<number> {
  if (action === 'exclude') {
    ns.exclude = await excludeFingerprint(excludedNames(E2E_PAGE_EXCLUDE))
    ns.isExcludeFixed = true
    ns.snapshots = []
  } else if (action === 'reset') {
    ns.reset = Math.max(nextId - 1, ns.reset + 1)
    ns.snapshots = []
  } else {
    const chosen = ns.snapshots.find((s) => s.id === id)
    if (!chosen) return json(res, 404, { error: 'unknown snapshot' })
    chosen.createdAt = Math.max(Date.now(), (inOrder(ns)[0]?.createdAt ?? 0) + 1)
  }
  return json(res, 200, { ok: true })
}

function testState(res: ServerResponse, testId: string): number {
  const ns = namespaceOf(testId)
  const latest = inOrder(ns)[0]
  return json(res, 200, {
    requests: ns.requests,
    snapshots: ns.snapshots.map((s) => {
      const whole = Buffer.concat(s.chunks)
      return {
        id: s.id,
        latest: s === latest,
        createdAt: s.createdAt,
        edited: s.edited,
        meta: s.meta,
        payload: whole.toString('utf8'),
        chunkBytes: s.chunks.map((c) => c.byteLength),
        checksumOk: sha256(whole) === s.meta.checksum,
        utf8Ok: s.chunks.every(utf8Ok),
      }
    }),
  })
}

/** `exclude=1`: with the page's list; `broken`: with one that cannot be read. `again=1`: a second, plain tag follows. */
async function sendIndex(res: ServerResponse, url: URL, ns: Namespace): Promise<number> {
  let html: string
  try {
    html = await readFile(FILES.index, 'utf8')
  } catch {
    return send(res, 500, 'missing file', 'text/plain; charset=utf-8')
  }
  const list = url.searchParams.get('exclude')
  if (list) {
    const bare = Buffer.from(html.replace(SYNC_SCRIPT_TAG, ''))
    const tag = syncScriptTag(E2E_PAGE_EXCLUDE)
    html = Buffer.from(injectSyncScript(bare, list === '1' ? tag : tag.replaceAll('{', '{,'))).toString()
  }
  if (url.searchParams.get('again')) html = html.replace('<meta charset', `${SYNC_SCRIPT_TAG}<meta charset`)
  if (!ns.isExcludeFixed) ns.exclude = await excludeFingerprint(excludedNames(list ? E2E_PAGE_EXCLUDE : {}))
  return send(res, 200, html, 'text/html; charset=utf-8')
}

async function codecModule(res: ServerResponse): Promise<number> {
  const source = await readFile(FILES.codec, 'utf8')
  return send(res, 200, stripTypeScriptTypes(source), 'text/javascript; charset=utf-8')
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const method = req.method ?? 'GET'
  const session = sessionOf(req)
  const marker = req.headers[SYNC_MARKER_HEADER.toLowerCase()] === '1'
  // Pages share the pages.dev site, so a sibling page's request carries this page's cookies: like the real gate,
  // refuse sync requests a browser marks as not same-origin (a missing header is allowed, for old browsers).
  const fetchSite = req.headers['sec-fetch-site']
  const sameOrigin = fetchSite === undefined || fetchSite === 'same-origin'
  const meta = url.pathname === SYNC_SNAPSHOT_PATH ? parseMeta(req.headers[SYNC_META_HEADER.toLowerCase()]) : null
  let status: number

  if (method === 'GET' && url.pathname === '/__test/health') status = send(res, 200, 'ok', 'text/plain')
  else if (method === 'GET' && url.pathname.startsWith('/__test/state/')) {
    status = testState(res, decodeURIComponent(url.pathname.slice('/__test/state/'.length)))
  } else if (method === 'POST' && url.pathname.startsWith('/__test/hub/')) {
    const [testId = '', action = ''] = url.pathname.slice('/__test/hub/'.length).split('/')
    status = await handleHub(res, namespaceOf(testId), action, Number(url.searchParams.get('id')))
  } else if (method === 'GET' && url.pathname === '/__test/blank') {
    status = send(res, 200, '<!doctype html><html lang="vi"><title>Trống</title></html>', 'text/html; charset=utf-8')
  } else if (method === 'GET' && url.pathname === '/__test/codec.js') status = await codecModule(res)
  else if (!session) status = send(res, 403, 'missing test cookie', 'text/plain')
  else if (method === 'GET' && url.pathname === '/') {
    status = await sendIndex(res, url, namespaceOf(session.testId))
  } else if (method === 'GET' && url.pathname === '/app.js') status = await sendFile(res, FILES.app, 'text/javascript')
  else if (method === 'GET' && url.pathname === SYNC_SCRIPT_PATH) {
    status = await sendFile(res, FILES.syncScript, 'text/javascript', 'run npm run build -w @docs-hub/gate')
  } else if (url.pathname.startsWith('/__hub/sync/') && !marker) status = json(res, 403, { v: 1, error: 'no marker' })
  else if (url.pathname.startsWith('/__hub/sync/') && !sameOrigin) {
    status = json(res, 403, { v: 1, error: 'not same-origin' })
  } else if (method === 'GET' && url.pathname === SYNC_STATE_PATH) {
    status = handleState(res, session.role, namespaceOf(session.testId), url.searchParams)
  } else if (method === 'GET' && url.pathname === SYNC_SNAPSHOT_PATH) {
    status = handleDownload(res, session.role, namespaceOf(session.testId), url.searchParams)
  } else if (method === 'POST' && url.pathname === SYNC_SNAPSHOT_PATH) {
    status = await handleSnapshot(req, res, session.role, namespaceOf(session.testId), meta)
  } else status = send(res, 404, 'Not found', 'text/plain')

  if (session && url.pathname.startsWith('/__hub/')) {
    namespaceOf(session.testId).requests.push({
      method,
      path: url.pathname,
      status,
      marker,
      ...(meta ? { meta } : {}),
      bytes: Number(req.headers['content-length'] ?? 0),
    })
  }
}

const port = Number(process.argv[2] ?? SYNC_E2E_PORT)
createServer((req, res) => {
  route(req, res).catch((error: unknown) => {
    console.error(error)
    if (!res.headersSent) send(res, 500, 'test server error', 'text/plain')
  })
}).listen(port, '127.0.0.1', () => {
  console.log(`sync test server on http://127.0.0.1:${port}`)
})
