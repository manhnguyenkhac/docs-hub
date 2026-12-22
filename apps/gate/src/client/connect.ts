// First contact of sync.js with the gate: GET /__hub/sync/state, retried on network errors and 5xx only
// (docs/ARCHITECTURE.md §4.6).
import { MIN_PUSH_INTERVAL_MS } from './loop'
import { isRetryableStatus, type SyncState } from './transport'

export interface ConnectDeps {
  fetchState(): Promise<{ status: number; state: SyncState | null }>
  /** The gate did not answer (network error or 5xx); it is asked again later. */
  offline(): void
  /** The gate answered 200 with `enabled: true`. */
  enable(state: SyncState): Promise<void>
  /** Any other answer: sync is off for this page session. */
  disable(status: number): void
  /** True once sync was torn down: pending retries stop. */
  stopped(): boolean
  /** Where the `online` event is listened to (the window). */
  events: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>
  warn(message: string, error?: unknown): void
}

/** Wait before asking again after a network error or 5xx when the browser does not report `online` first. */
export const STATE_RETRY_MS = MIN_PUSH_INTERVAL_MS

export async function connect(deps: ConnectDeps): Promise<void> {
  if (deps.stopped()) return
  const { status, state } = await deps.fetchState()
  if (deps.stopped()) return
  if (isRetryableStatus(status)) {
    deps.offline()
    // Network error or 5xx: try again when the browser is back online, or in a minute, whichever comes first.
    let timer: ReturnType<typeof setTimeout> | undefined
    const retry = () => {
      clearTimeout(timer)
      deps.events.removeEventListener('online', retry)
      connect(deps).catch((error: unknown) => deps.warn('state check failed', error))
    }
    deps.events.addEventListener('online', retry)
    timer = setTimeout(retry, STATE_RETRY_MS)
    return
  }
  // 401/403/404/405/410, any other answer, an invalid body or enabled: false: not for this session.
  if (!state?.enabled) {
    deps.disable(status)
    return
  }
  await deps.enable(state)
}
