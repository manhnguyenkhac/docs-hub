import { apiTokens, createDb, type Db, desc, eq, sql } from '@docs-hub/db'
import {
  type ApiTokenCreated,
  type ApiTokenInfo,
  type ApiTokensResponse,
  CreateApiTokenSchema,
  generateApiToken,
  sha256Hex,
} from '@docs-hub/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'
import { readJsonBody } from '../lib/json-body.ts'

// API tokens (contract in @docs-hub/shared tokens.ts). Owner session only: a token can neither list nor create tokens.
// What a token may do is the table in auth/api-token.ts.

// Never selects token_hash.
const INFO = {
  id: apiTokens.id,
  name: apiTokens.name,
  scopes: apiTokens.scopes,
  lastUsedAt: apiTokens.lastUsedAt,
  revokedAt: apiTokens.revokedAt,
}

type InfoRow = Omit<ApiTokenInfo, 'lastUsedAt' | 'revokedAt'> & { lastUsedAt: Date | null; revokedAt: Date | null }

const toInfo = (row: InfoRow): ApiTokenInfo => ({
  ...row,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  revokedAt: row.revokedAt?.toISOString() ?? null,
})

/** Newest first, revoked ones included. */
async function listTokens(db: Db): Promise<ApiTokenInfo[]> {
  return (await db.select(INFO).from(apiTokens).orderBy(desc(apiTokens.id))).map(toInfo)
}

export const tokensRoutes = new Hono<AppEnv>()

tokensRoutes.get('/', async (c) => c.json<ApiTokensResponse>({ tokens: await listTokens(createDb(c.env.DB)) }))

tokensRoutes.post('/', async (c) => {
  const body = await readJsonBody(c, CreateApiTokenSchema)
  if (!body) return apiError(c, 400, 'bad_request', 'Invalid request body')
  const token = generateApiToken()
  const [row] = await createDb(c.env.DB)
    .insert(apiTokens)
    .values({ name: body.name, scopes: [...new Set(body.scopes)], tokenHash: await sha256Hex(token) })
    .returning(INFO)
  return c.json<ApiTokenCreated>({ token, info: toInfo(row as InfoRow) })
})

tokensRoutes.delete('/:id', async (c) => {
  const id = /^[1-9]\d{0,14}$/.test(c.req.param('id')) ? Number(c.req.param('id')) : 0
  const db = createDb(c.env.DB)
  // Revoking again keeps the first revocation time.
  const revoked = await db
    .update(apiTokens)
    .set({ revokedAt: sql`coalesce(${apiTokens.revokedAt}, ${Date.now()})` })
    .where(eq(apiTokens.id, id))
    .returning({ id: apiTokens.id })
  if (revoked.length === 0) return apiError(c, 404, 'token_not_found', 'No such API token')
  return c.json<ApiTokensResponse>({ tokens: await listTokens(db) })
})
