import { z } from 'zod'
import { GITHUB_API_ORIGIN, GITHUB_API_VERSION, GITHUB_USER_AGENT } from '../github/app.ts'
import { emailForGitHubId } from './config.ts'

// Replaces Better Auth's GitHub `getUserInfo`, which also calls GET /user/emails and refuses the sign-in when the
// email is private: a GitHub App user token needs the "Email addresses" permission for that, which D-09 does not
// grant. Only the numeric id matters for the owner check (D-47).

const GitHubUserSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullish(),
  avatar_url: z.string().nullish(),
})

export type GitHubUserProfile = z.infer<typeof GitHubUserSchema>

export interface GitHubUserInfo {
  /** The local user Better Auth creates; the identity (account id) comes from `data.id`. */
  user: { name: string; email: string; image?: string; emailVerified: boolean }
  data: GitHubUserProfile
}

/** Reads the signed-in GitHub user with their user token; null when GitHub refuses or answers something unexpected. */
export async function fetchGitHubUser(accessToken: string | undefined): Promise<GitHubUserInfo | null> {
  if (!accessToken) return null
  let response: Response
  try {
    response = await fetch(`${GITHUB_API_ORIGIN}/user`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': GITHUB_USER_AGENT,
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
      },
      redirect: 'manual',
    })
  } catch {
    return null
  }
  if (response.status !== 200) return null
  const parsed = GitHubUserSchema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) return null
  const profile = parsed.data
  return {
    user: {
      name: profile.name || profile.login,
      email: emailForGitHubId(String(profile.id)),
      ...(profile.avatar_url ? { image: profile.avatar_url } : {}),
      emailVerified: false,
    },
    data: profile,
  }
}
