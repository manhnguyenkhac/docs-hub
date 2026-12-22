import { signGrant } from '../../packages/shared/src/gate.ts'
import { GATE_SECRETS } from './constants.ts'

/** The address the hub sends the owner to: a grant signed at `signedAt` that opens `to`. */
export async function grantUrl({ slug, origin }: { slug: string; origin: string }, signedAt = Date.now(), to = '/') {
  const grant = await signGrant(GATE_SECRETS.GRANT_SECRET, slug, signedAt)
  return `${origin}/__hub/grant?${new URLSearchParams({ t: grant, to })}`
}
