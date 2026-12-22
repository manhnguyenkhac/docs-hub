// Who opened the page and who was refused (`access_log`). Anybody can cause refusals, so only some of them are written:
// the rows share the daily D1 writes that grants and logins need.
import { clientIpHash } from './client-ip.ts'
import { type AccessKind, writeAccessLog } from './store.ts'
import { runLater, type Visit } from './visit.ts'

const MINUTE_MS = 60_000
/**
 * Refusals written per minute for all pages together. A row costs up to 6 of the 100,000 daily writes: 3 now (the row
 * and two index entries) and as many when the hub's cron deletes it. So a flood that lasts all day takes at most 43,200
 * of them (7,200 rows), and a minute with 5 refused networks is already unusual for a personal hub.
 */
export const MAX_DENIED_PER_MINUTE = 5
/** Anybody can choose the path of a refused request, and the rows stay for months. */
const MAX_PATH_LENGTH = { denied: 100, other: 500 }

/** The log of one isolate. It remembers which networks it has written a refusal for in the current minute. */
export class AccessLog {
  #minute = 0
  readonly #refusedNetworks = new Set<string>()

  write(visit: Visit, kind: AccessKind): void {
    runLater(visit, 'access log', async () => {
      const ipHash = await clientIpHash(visit.config.cookieSecret, visit.request)
      if (kind === 'denied' && !this.#mayBeWritten(ipHash, visit.now)) return
      const entry = {
        slug: visit.slug,
        at: visit.now,
        kind,
        ipHash,
        path: visit.url.pathname.slice(0, MAX_PATH_LENGTH[kind === 'denied' ? 'denied' : 'other']),
      }
      await writeAccessLog(visit.db, entry, { max: MAX_DENIED_PER_MINUTE, windowMs: MINUTE_MS })
    })
  }

  #mayBeWritten(ipHash: string, now: number): boolean {
    const minute = Math.floor(now / MINUTE_MS)
    if (minute !== this.#minute) {
      this.#minute = minute
      this.#refusedNetworks.clear()
    }
    // Each network here has had its row or met the limit, so after that many D1 need not be asked again.
    if (this.#refusedNetworks.has(ipHash) || this.#refusedNetworks.size >= MAX_DENIED_PER_MINUTE) return false
    this.#refusedNetworks.add(ipHash)
    return true
  }
}
