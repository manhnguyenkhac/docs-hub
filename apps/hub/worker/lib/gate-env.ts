import { GATE_GRANT_PATH, MIN_SECRET_LENGTH, RETURN_PATH_PARAM, SHARE_TOKEN_PARAM } from '@docs-hub/shared'
import { z } from 'zod'

// What the hub shares with the gate (docs/ARCHITECTURE.md §4.5, D-20): the secrets behind owner grants and page
// passwords, and the host the pages are served on. Read with zod like the other secrets (D-37).

export class GateConfigError extends Error {
  override name = 'GateConfigError'
}

export interface GateConfig {
  grantSecret: string
  passwordPepper: string
  /** Host of the Pages project; a page is served on `<slug>.<pagesHost>`. */
  pagesHost: string
}

const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/

const GateEnvSchema = z.object({
  GRANT_SECRET: z.string().min(MIN_SECRET_LENGTH),
  PASSWORD_PEPPER: z.string().min(MIN_SECRET_LENGTH),
  PAGES_HOST: z.string().regex(HOST_PATTERN),
})

/** Reads the gate settings; the error names the bad variables, never their values. */
export function parseGateEnv(env: unknown): GateConfig {
  const parsed = GateEnvSchema.safeParse(env)
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'env')))]
    throw new GateConfigError(`The gate is not configured: ${names.join(', ')}`)
  }
  return {
    grantSecret: parsed.data.GRANT_SECRET,
    passwordPepper: parsed.data.PASSWORD_PEPPER,
    pagesHost: parsed.data.PAGES_HOST,
  }
}

/** The settings, or null after logging which variables are missing: the caller answers 503. */
export function readGateEnv(env: unknown): GateConfig | null {
  try {
    return parseGateEnv(env)
  } catch (error) {
    if (!(error instanceof GateConfigError)) throw error
    console.error(error.message)
    return null
  }
}

/** Pathname a page starts at: `/`, or its entry file when that is not index.html. */
export function startPath(entry: string): string {
  return entry === 'index.html' ? '/' : encodeURI(`/${entry}`)
}

/** Where the gate takes a grant. The host comes from the slug and the settings only, never from the request. */
export function grantUrl(pagesHost: string, slug: string, grant: string, to: string): string {
  const query = new URLSearchParams({ t: grant, [RETURN_PATH_PARAM]: to })
  return `https://${slug}.${pagesHost}${GATE_GRANT_PATH}?${query}`
}

/** Where the page opens; who gets in is up to its level. */
export function pageUrl(pagesHost: string, slug: string, entry: string): string {
  return `https://${slug}.${pagesHost}${startPath(entry)}`
}

export function shareUrl(pagesHost: string, slug: string, entry: string, token: string): string {
  return `${pageUrl(pagesHost, slug, entry)}?${new URLSearchParams({ [SHARE_TOKEN_PARAM]: token })}`
}
