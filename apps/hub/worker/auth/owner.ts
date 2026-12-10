// The owner-only gate for Better Auth's `user.validateUserInfo` (D-19, D-47). Better Auth runs it before it creates a
// user, links an account or signs a returning OAuth user in, with the raw provider profile; returning `{ error }`
// refuses the sign-in before anything is written.

export const NOT_OWNER = 'not_owner'

export interface ValidateUserInfoInput {
  source: { method: string; oauth?: { providerId: string; profile?: Record<string, unknown> | undefined } | undefined }
}

/** Allows only a GitHub OAuth sign-in whose profile id is `ownerGitHubId`. */
export function ownerOnly(ownerGitHubId: string) {
  return ({ source }: ValidateUserInfoInput): { error: string } | undefined => {
    if (source.method !== 'oauth' || source.oauth?.providerId !== 'github') return { error: NOT_OWNER }
    const id = source.oauth.profile?.id
    const matches = (typeof id === 'number' || typeof id === 'string') && String(id) === ownerGitHubId
    return matches ? undefined : { error: NOT_OWNER }
  }
}
