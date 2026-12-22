// Drives the gate in tests the way Pages does: one event context per request, files from the Pages asset server.
import { createPagesEventContext, waitOnExecutionContext } from 'cloudflare:test'
import { env as workerEnv } from 'cloudflare:workers'
import { hashPassword } from '@docs-hub/shared/gate'
import type { GateEnv } from '../config.ts'
import { createSessionCookie, type Session, type SessionKind } from '../cookie.ts'
import { createGate } from '../gate.ts'
import type { Visibility } from '../store.ts'
import type { GateContext } from '../visit.ts'

export const env = workerEnv as unknown as Required<GateEnv>
/** Slug of the sample site, from its `/__hub/page.json` (vitest.config.ts). */
export const SLUG = 'trang-mau'
export const HOST = 'https://trang-mau.pages.test'
/** Every deployment stays reachable under its own hash URL. */
export const OLD_DEPLOYMENT_HOST = 'https://a1b2c3d4.pages.test'
export const HUB = 'https://hub.test'
/** In index.html of the sample site, and in no page the gate writes. */
export const CONTENT = 'Nội dung cần bảo vệ'
export const PASSWORD = 'abcd-efgh-jkmn'

export type Gate = ReturnType<typeof createGate>

export interface Visitor {
  gate?: Gate
  /** Replaces bindings, e.g. a broken database. */
  env?: Partial<Record<keyof GateEnv, unknown>>
  method?: string
  cookie?: string
  headers?: Record<string, string>
  body?: BodyInit
}

export const NAVIGATION = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
export const SUBRESOURCE = { 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' }

/** Sends one request through a gate (a new isolate unless given) and waits for its background work. */
export async function send(url: string, visitor: Visitor = {}): Promise<Response> {
  const { gate = createGate(), method = 'GET', cookie, headers = NAVIGATION, body } = visitor
  const request = new Request(url.startsWith('/') ? `${HOST}${url}` : url, {
    method,
    // Requests arrive like this in Workers: the asset server's redirects go to the browser.
    redirect: 'manual',
    headers: { 'CF-Connecting-IP': '203.0.113.7', ...headers, ...(cookie === undefined ? {} : { Cookie: cookie }) },
    ...(body === undefined ? {} : { body }),
  })
  const bindings = { ...env, ...visitor.env } as GateEnv
  const context = createPagesEventContext<PagesFunction<Cloudflare.Env>>({
    request: request as Request<unknown, IncomingRequestCfProperties>,
    params: {},
    data: {},
    next: (forwarded: Request) => bindings.ASSETS.fetch(forwarded),
  })
  const response = await gate({ ...context, env: bindings } as unknown as GateContext)
  await waitOnExecutionContext(context)
  return response
}

/** Submits the password form like a browser does. */
export function sendLogin(password: string, visitor: Visitor & { to?: string } = {}): Promise<Response> {
  return send('/__hub/login', {
    method: 'POST',
    ...visitor,
    headers: {
      ...NAVIGATION,
      Origin: HOST,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...visitor.headers,
    },
    body: visitor.body ?? new URLSearchParams({ password, to: visitor.to ?? '/' }).toString(),
  })
}

/** `name=value` as a browser sends it back, from a Set-Cookie value. */
export function cookiePair(setCookie: string | null): string {
  return (setCookie ?? '').split(';')[0] ?? ''
}

export async function cookieFor(
  kind: SessionKind,
  change: Partial<Session> & { slug?: string; secret?: string } = {},
): Promise<string> {
  const { slug = SLUG, secret = env.COOKIE_SECRET, ...session } = change
  const now = Date.now()
  const full = { kind, credVersion: 1, expiresAt: now + 60_000, linkId: kind === 'link' ? 1 : 0, ...session }
  return cookiePair(await createSessionCookie(secret, slug, full, now))
}

// --- Database ---

/** Empties the tables of the gate. */
export async function clearDatabase(): Promise<void> {
  const gateTables = ['page_access', 'share_links', 'used_grants', 'rate_limits', 'access_log']
  const tables = [...gateTables, 'pages', 'sync_snapshots', 'sync_chunks', 'kv_cache']
  await env.DB.batch(tables.map((table) => env.DB.prepare(`DELETE FROM ${table}`)))
}

export async function setRule(visibility: Visibility | string, credVersion = 1, password?: string): Promise<void> {
  const record = password === undefined ? null : await hashPassword(password, env.PASSWORD_PEPPER)
  await env.DB.prepare(
    `INSERT OR REPLACE INTO page_access (slug, visibility, cred_version, password_hash, password_salt)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(SLUG, visibility, credVersion, record?.hash ?? null, record?.salt ?? null)
    .run()
}

export async function addShareLink(link: {
  id: number
  tokenHash: string
  slug?: string
  expiresAt?: number
  revokedAt?: number | null
}): Promise<void> {
  const { id, tokenHash, slug = SLUG, expiresAt = Date.now() + 86_400_000, revokedAt = null } = link
  await env.DB.prepare(
    'INSERT INTO share_links (id, slug, token_hash, label, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(id, slug, tokenHash, 'Link thử', expiresAt, revokedAt)
    .run()
}

export async function accessLog(): Promise<{ slug: string; kind: string; path: string; ip_hash: string }[]> {
  const { results } = await env.DB.prepare('SELECT slug, kind, path, ip_hash FROM access_log ORDER BY id').all<{
    slug: string
    kind: string
    path: string
    ip_hash: string
  }>()
  return results
}

/** The real database, except that statements matching `pattern` fail. */
export function failingDatabase(pattern: RegExp): D1Database {
  return new Proxy(env.DB, {
    get(db, property) {
      if (property === 'prepare') {
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error(`D1_ERROR: ${sql}`)
          return db.prepare(sql)
        }
      }
      const value = Reflect.get(db, property, db)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })
}
