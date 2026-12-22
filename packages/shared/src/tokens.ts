import { z } from 'zod'

// Contract of the API token endpoints (T4.7), behind the owner's session only:
//   GET    /api/tokens      → ApiTokensResponse
//   POST   /api/tokens      CreateApiToken → ApiTokenCreated
//   DELETE /api/tokens/:id  → ApiTokensResponse
// A token is sent as `Authorization: Bearer dhp_…`. The Worker lists which route accepts which scope.

/** Mirrors API_TOKEN_SCOPES of `@docs-hub/db`; the Worker checks at compile time that they stay equal. */
export const TOKEN_SCOPES = ['pages:write', 'deploys:report', 'sync:import', 'backup:read'] as const
export type TokenScope = (typeof TOKEN_SCOPES)[number]

export const CreateApiTokenSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(z.enum(TOKEN_SCOPES)).min(1).max(TOKEN_SCOPES.length),
})
export type CreateApiToken = z.infer<typeof CreateApiTokenSchema>

export interface ApiTokenInfo {
  id: number
  name: string
  scopes: TokenScope[]
  /** ISO 8601 times. */
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface ApiTokensResponse {
  tokens: ApiTokenInfo[]
}

/** The only answer that carries the token; it cannot be read again. */
export interface ApiTokenCreated {
  token: string
  info: ApiTokenInfo
}
