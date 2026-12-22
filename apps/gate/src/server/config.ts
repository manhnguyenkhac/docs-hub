// Secrets of the Pages project (docs/ARCHITECTURE.md §6). No zod in the gate: it would cost cold-start CPU on every
// page, so its few inputs are checked by hand.
import { MIN_SECRET_LENGTH } from '@docs-hub/shared/gate'

export type GateEnv = Env & {
  ASSETS: { fetch: typeof fetch }
  GRANT_SECRET?: string
  COOKIE_SECRET?: string
  PASSWORD_PEPPER?: string
  HUB_URL?: string
}

export interface GateConfig {
  grantSecret: string
  cookieSecret: string
  pepper: string
  /** Origin of the hub, without a trailing slash. */
  hubOrigin: string
}

/** The gate cannot decide safely, so it refuses. The message names what is wrong, never a value. */
export class GateSetupError extends Error {
  override name = 'GateSetupError'
}

function readSecret(env: GateEnv, name: 'GRANT_SECRET' | 'COOKIE_SECRET' | 'PASSWORD_PEPPER'): string {
  const value = env[name]
  if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH) throw new GateSetupError(`${name} is not set`)
  return value
}

function readHubOrigin(value: string | undefined): string {
  const url = URL.parse(value ?? '')
  const isLocal = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1'
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && isLocal))) {
    throw new GateSetupError('HUB_URL is not set')
  }
  return url.origin
}

export function readConfig(env: GateEnv): GateConfig {
  return {
    grantSecret: readSecret(env, 'GRANT_SECRET'),
    cookieSecret: readSecret(env, 'COOKIE_SECRET'),
    pepper: readSecret(env, 'PASSWORD_PEPPER'),
    hubOrigin: readHubOrigin(env.HUB_URL),
  }
}
