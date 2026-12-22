// Who opened the page and who was refused (`access_log`). The rows share the daily D1 writes that grants and logins need,
// and a script can open a page all day long, so only some of them are written.
import { clientIpHash } from './client-ip.ts'
import { type AccessKind, writeAccessLog } from './store.ts'
import { runLater, type Visit } from './visit.ts'

const MINUTE_MS = 60_000
/**
 * Refusals written per minute for all pages together. D1 Free has 100,000 row writes a day. At worst these are used by:
 * - refusals: 25,920. A row costs up to 6: 3 now (itself and two index entries), as many when the hub's cron deletes it;
 * - wrong passwords: 18,000 for three pages with a password (PAGE_LIMIT in login.ts);
 * - data sync: 40,600 (MAX_CHUNKS_PER_DAY in sync-store.ts).
 * That leaves 15,480 for grants, visits and the hub. A fourth refusal per minute would take 8,640 of them. People who
 * know the password or a link are not limited: a login costs up to 6, opening a link 1, a visit 6 every VISIT_WINDOW_MS.
 */
export const MAX_DENIED_PER_MINUTE = 3
/** A visit of somebody let in: one row per page, network and kind in this time, over all isolates. */
export const VISIT_WINDOW_MS = 10 * MINUTE_MS
/** Anybody can choose the path of a refused request, and all rows stay for months. */
const MAX_PATH_LENGTH = { denied: 100, other: 200 }

/** The log of one isolate: one row per page, network and kind a minute for refusals, every VISIT_WINDOW_MS for visits. */
export class AccessLog {
  #minute = 0
  #refusals = 0
  /** Until when each page, kind and network has had its row. */
  readonly #written = new Map<string, number>()

  write(visit: Visit, kind: AccessKind): void {
    runLater(visit, 'access log', async () => {
      const ipHash = await clientIpHash(visit.config.cookieSecret, visit.request)
      if (!this.#mayBeWritten(`${visit.slug} ${kind} ${ipHash}`, kind, visit.now)) return
      const entry = {
        slug: visit.slug,
        at: visit.now,
        kind,
        ipHash,
        path: visit.url.pathname.slice(0, MAX_PATH_LENGTH[kind === 'denied' ? 'denied' : 'other']),
      }
      await writeAccessLog(visit.db, entry, { max: MAX_DENIED_PER_MINUTE, windowMs: MINUTE_MS }, VISIT_WINDOW_MS)
    })
  }

  #mayBeWritten(visitor: string, kind: AccessKind, now: number): boolean {
    const minute = Math.floor(now / MINUTE_MS)
    if (minute !== this.#minute) {
      this.#minute = minute
      this.#refusals = 0
      for (const [key, until] of this.#written) if (until <= now) this.#written.delete(key)
    }
    if ((this.#written.get(visitor) ?? 0) > now) return false
    // Each refusal here has had its row or met the limit, so after that many D1 need not be asked again.
    if (kind === 'denied' && ++this.#refusals > MAX_DENIED_PER_MINUTE) return false
    this.#written.set(visitor, kind === 'denied' ? (minute + 1) * MINUTE_MS : now + VISIT_WINDOW_MS)
    return true
  }
}
