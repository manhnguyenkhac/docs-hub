// Entry of /__hub/sync.js, injected first in <head> of pages with `sync: true` (docs/ARCHITECTURE.md §4.6, D-45).
// It must never throw into the page and never delay it: patches are installed synchronously, everything else
// runs asynchronously.
import { SYNC_EVENT, SYNC_MAX_PAYLOAD_BYTES, type SyncEventDetail } from '../sync-protocol'
import { captureTargetsOf, installCapture } from './capture'
import { createEncodeContext } from './codec'
import { collectSnapshot, localStorageFingerprint } from './collect'
import { createSyncLoop, MIN_PUSH_INTERVAL_MS, RECONCILE_INTERVAL_MS } from './loop'
import { createMetaStore } from './meta'
import { preparePayload } from './payload'
import { fetchSyncState, isRetryableStatus, uploadSnapshot } from './transport'

const BOOT_KEY = Symbol.for('docs-hub.sync')

function warn(message: string, error?: unknown): void {
  console.warn(`[docs-hub sync] ${message}`, error ?? '')
}

function canRun(win: Window): boolean {
  try {
    return (
      win.top === win &&
      win.isSecureContext &&
      typeof win.indexedDB === 'object' &&
      typeof win.crypto?.subtle === 'object' &&
      typeof win.fetch === 'function' &&
      !(BOOT_KEY in win)
    )
  } catch {
    return false
  }
}

function boot(win: Window & typeof globalThis): void {
  Object.defineProperty(win, BOOT_KEY, { value: true })
  const doc = win.document
  const fetchFn = win.fetch.bind(win)
  const metaStore = createMetaStore(win.indexedDB)
  const dispatch = (detail: SyncEventDetail) => win.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail }))

  const readFingerprint = () => {
    try {
      return localStorageFingerprint(win.localStorage)
    } catch {
      return ''
    }
  }
  // localStorage as of the last snapshot (or boot), to catch writes that bypass the patched methods.
  let fingerprint = readFingerprint()

  const loop = createSyncLoop({
    async prepare(gen) {
      const createdAt = Date.now()
      const { payload, fingerprint: taken } = await collectSnapshot(win, createEncodeContext(SYNC_MAX_PAYLOAD_BYTES))
      fingerprint = taken
      return preparePayload(payload, gen, createdAt)
    },
    upload: (snap, ids, reason, keepalive) => uploadSnapshot(fetchFn, snap, ids, { reason, keepalive }),
    loadMeta: () => metaStore.load(),
    saveMeta: (patch) => metaStore.save(patch),
    localStorageChanged() {
      const now = readFingerprint()
      return now !== fingerprint
    },
    isVisible: () => doc.visibilityState === 'visible',
    now: () => Date.now(),
    emit(detail) {
      // The loop stops itself on 401/403/…; remove the patches and listeners too.
      if (detail.type === 'disabled') teardown()
      dispatch(detail)
    },
  })

  const uninstall = installCapture(captureTargetsOf(win), loop.markDirty)
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') void loop.flush('hidden')
  }
  const onPageHide = () => void loop.flush('pagehide')
  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('pagehide', onPageHide)

  let interval: ReturnType<typeof setInterval> | undefined
  let tornDown = false
  function teardown(): void {
    tornDown = true
    loop.stop()
    uninstall()
    doc.removeEventListener('visibilitychange', onVisibility)
    win.removeEventListener('pagehide', onPageHide)
    clearInterval(interval)
    interval = undefined
  }

  const connect = async (): Promise<void> => {
    const { status, state } = await fetchSyncState(fetchFn)
    if (isRetryableStatus(status)) {
      // Network error or 5xx: try again when the browser is back online, or in a minute.
      let retryTimer: ReturnType<typeof setTimeout> | undefined
      const retry = () => {
        clearTimeout(retryTimer)
        win.removeEventListener('online', retry)
        void connect().catch((error: unknown) => warn('state check failed', error))
      }
      win.addEventListener('online', retry)
      retryTimer = setTimeout(retry, MIN_PUSH_INTERVAL_MS)
      return
    }
    // 401/403/404/405/410, any other answer, an invalid body or enabled: false: not for this session.
    if (!state?.enabled) {
      teardown()
      dispatch({ type: 'disabled', status })
      return
    }
    await loop.start(state)
    if (!tornDown) interval = setInterval(() => void loop.tick(), RECONCILE_INTERVAL_MS)
  }
  void connect().catch((error: unknown) => warn('start failed', error))
}

try {
  if (canRun(window)) boot(window)
} catch (error) {
  warn('disabled after an unexpected error', error)
}
