// Entry of /__hub/sync.js, injected first in <head> of pages with `sync: true` (docs/ARCHITECTURE.md §4.6, D-45).
// It must never throw into the page and never delay it: patches are installed synchronously, everything else
// runs asynchronously.
import {
  SYNC_EVENT,
  SYNC_EXCLUDE_ATTRIBUTE,
  SYNC_MAX_PAYLOAD_BYTES,
  type SyncEventDetail,
  type SyncExclude,
} from '../sync-protocol'
import { captureTargetsOf, installCapture } from './capture'
import { createEncodeContext } from './codec'
import { collectSnapshot, localStorageFingerprint } from './collect'
import { connect } from './connect'
import { createExcludeMatcher, parseExcludeAttribute } from './exclude'
import { createSyncLoop, RECONCILE_INTERVAL_MS } from './loop'
import { createMetaStore } from './meta'
import { preparePayload } from './payload'
import { fetchSyncState, uploadSnapshot } from './transport'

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

function boot(win: Window & typeof globalThis, extraExclude: SyncExclude): void {
  Object.defineProperty(win, BOOT_KEY, { value: true })
  const doc = win.document
  const fetchFn = win.fetch.bind(win)
  const metaStore = createMetaStore(win.indexedDB)
  const exclude = createExcludeMatcher(extraExclude)
  const dispatch = (detail: SyncEventDetail) => win.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail }))

  const readFingerprint = () => {
    try {
      return localStorageFingerprint(win.localStorage, exclude)
    } catch {
      return ''
    }
  }
  // localStorage as of the last snapshot (or boot), to catch writes that bypass the patched methods.
  let fingerprint = readFingerprint()

  const loop = createSyncLoop({
    async prepare(gen) {
      const createdAt = Date.now()
      const { payload, fingerprint: taken } = await collectSnapshot(
        win,
        createEncodeContext(SYNC_MAX_PAYLOAD_BYTES),
        exclude,
      )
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
      // The loop stops itself on 401/403/… and never pushes after needs-restore (until T5.3): remove the patches,
      // listeners and the interval too.
      if (detail.type === 'disabled' || detail.type === 'needs-restore') teardown()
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

  connect({
    fetchState: () => fetchSyncState(fetchFn),
    async enable(state) {
      await loop.start(state)
      if (!tornDown) interval = setInterval(() => void loop.tick(), RECONCILE_INTERVAL_MS)
    },
    disable(status) {
      teardown()
      dispatch({ type: 'disabled', status })
    },
    stopped: () => tornDown,
    events: win,
    warn,
  }).catch((error: unknown) => warn('start failed', error))
}

try {
  if (canRun(window)) {
    // Read synchronously: document.currentScript is only set while this classic script runs.
    const extra = parseExcludeAttribute(document.currentScript?.getAttribute(SYNC_EXCLUDE_ATTRIBUTE) ?? null)
    if (extra) boot(window, extra)
    else warn(`invalid ${SYNC_EXCLUDE_ATTRIBUTE}: sync is off for this page`)
  }
} catch (error) {
  warn('disabled after an unexpected error', error)
}
