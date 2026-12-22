import { waitUntil } from 'cloudflare:workers'
import { type ApiTokenScope, apiTokens, createDb, type Db, eq } from '@docs-hub/db'
import { API_TOKEN_PATTERN, sha256Hex } from '@docs-hub/shared'
import type { Context } from 'hono'
import { apiError } from '../lib/api-error.ts'
import type { AppEnv } from './middleware.ts'

// API tokens (T4.7): `Authorization: Bearer dhp_…`, for the CLI, the MCP server and the deploy workflow.

export interface TokenRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  /** Pattern as in the Hono routes: `:name` stands for one path segment. */
  path: string
  scope: ApiTokenScope
  /** The owner's session is refused too: only the workflow reports deploys. */
  tokenOnly?: true
}

/**
 * Every route an API token can reach and the scope it needs. A route that is not listed refuses tokens, so a new route
 * is out of their reach until someone adds it here: access rules, passwords, share links and the tokens themselves
 * must never be.
 */
export const TOKEN_ROUTES: readonly TokenRoute[] = [
  { method: 'POST', path: '/api/deploys', scope: 'deploys:report', tokenOnly: true },
  { method: 'GET', path: '/api/pages', scope: 'pages:write' },
  { method: 'GET', path: '/api/pages/:slug/meta', scope: 'pages:write' },
  { method: 'PUT', path: '/api/pages/:slug/meta', scope: 'pages:write' },
  { method: 'GET', path: '/api/pages/:slug/versions', scope: 'pages:write' },
  { method: 'GET', path: '/api/pages/:slug/versions/:commit/files', scope: 'pages:write' },
  { method: 'POST', path: '/api/pages/:slug/restore', scope: 'pages:write' },
  { method: 'GET', path: '/api/blobs/:sha', scope: 'pages:write' },
  { method: 'POST', path: '/api/publish/blobs', scope: 'pages:write' },
  { method: 'POST', path: '/api/publish/commit', scope: 'pages:write' },
  { method: 'GET', path: '/api/backup', scope: 'backup:read' },
  { method: 'GET', path: '/api/backup/snapshots/:id/chunks/:idx', scope: 'backup:read' },
]

const COMPILED = TOKEN_ROUTES.map((route) => ({
  route,
  pattern: new RegExp(`^${route.path.replace(/:[a-z]+/g, '[^/]+')}$`),
}))

/** The table entry of a request; `path` is Hono's `c.req.path`, the same string the router matches. */
export function tokenRouteOf(method: string, path: string): TokenRoute | undefined {
  return COMPILED.find(({ route, pattern }) => route.method === method && pattern.test(path))?.route
}

/** `last_used_at` only tells the owner whether a token is still in use: one write per token and hour is enough. */
export const LAST_USED_INTERVAL_MS = 60 * 60 * 1000

async function markUsed(db: Db, id: number, at: number): Promise<void> {
  try {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: new Date(at) })
      .where(eq(apiTokens.id, id))
  } catch (error) {
    console.error(`API token: last_used_at update failed: ${(error as Error).name}`)
  }
}

/**
 * Checks a request that carries an `Authorization` header: null when its token may use this route, the refusal
 * otherwise. Anything wrong with the token itself is the same 401, whether it is malformed, unknown or revoked.
 */
export async function refuseToken(c: Context<AppEnv>, authorization: string): Promise<Response | null> {
  const invalid = () => apiError(c, 401, 'invalid_token', 'Invalid API token')
  const token = /^Bearer +(\S+)$/i.exec(authorization)?.[1]
  if (!token || !API_TOKEN_PATTERN.test(token)) return invalid()

  const db = createDb(c.env.DB)
  const [row] = await db
    .select({
      id: apiTokens.id,
      scopes: apiTokens.scopes,
      revokedAt: apiTokens.revokedAt,
      lastUsedAt: apiTokens.lastUsedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, await sha256Hex(token)))
  if (!row || row.revokedAt !== null) return invalid()

  const route = tokenRouteOf(c.req.method, c.req.path)
  if (!route || !row.scopes.includes(route.scope)) {
    return apiError(c, 403, 'token_not_allowed', 'This API token cannot use this endpoint')
  }
  const now = Date.now()
  if (row.lastUsedAt === null || now - row.lastUsedAt.getTime() >= LAST_USED_INTERVAL_MS) {
    waitUntil(markUsed(db, row.id, now))
  }
  return null
}
