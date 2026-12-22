// One request and everything the gate knows about it once the page's rule is loaded.

import type { AccessLog } from './access-log.ts'
import type { GateConfig, GateEnv } from './config.ts'
import type { Session } from './cookie.ts'
import { isOpenedInTab } from './request.ts'
import { accessRequired } from './responses.ts'
import type { AccessKind, PageRule } from './store.ts'

export type GateContext = EventContext<Env, string, Record<string, unknown>> & { env: GateEnv }

export interface Visit {
  context: GateContext
  request: Request
  url: URL
  config: GateConfig
  db: D1Database
  slug: string
  /** The commit this deployment was built from (`page.json`). */
  commit: string
  rule: PageRule
  /** A session that opens the page under its current rule, or null. */
  session: Session | null
  /** Epoch milliseconds, the same for the whole request. */
  now: number
  log: AccessLog
}

/**
 * For endpoints only the owner may call (the data sync): the refusal to send, or null for the owner. Share and
 * password cookies are refused, on public pages too. It does not replace the endpoint's own cross-site checks: a
 * sibling page on pages.dev can send requests that carry this cookie.
 */
export function requireOwner(visit: Visit): Response | null {
  return visit.session?.kind === 'owner' ? null : accessRequired(visit.request, visit.config.hubOrigin)
}

/** Work after the answer: it can neither delay nor change it. Only the error's name is logged. */
export function runLater(visit: Visit, what: string, work: () => Promise<void>): void {
  visit.context.waitUntil(
    work().catch((error: unknown) => {
      console.error(`gate: ${what} failed: ${error instanceof Error ? error.name : 'unknown error'}`)
    }),
  )
}

/** A page that was opened or refused. Frames are left out, except those behind a page's own service worker. */
export function logAccess(visit: Visit, kind: AccessKind): void {
  if (isOpenedInTab(visit.request)) visit.log.write(visit, kind)
}

/** A wrong password or a refused grant. A script chooses its own headers, so Sec-Fetch-Dest must not hide these. */
export function logRefusedAttempt(visit: Visit): void {
  visit.log.write(visit, 'denied')
}
