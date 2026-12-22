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
import { collectSnapshot, databaseNames, localStorageFingerprint } from './collect'
import { connect } from './connect'
import { createExcludeMatcher, parseExcludeAttribute } from './exclude'
import { createSyncLoop, RECONCILE_INTERVAL_MS } from './loop'
import { createMetaStore } from './meta'
import { createNotices, showRestoreScreen } from './notice'
import { joinChunks, parsePayload, preparePayload } from './payload'
import { finishPendingRestore, RESTORE_FLAG, withStorageLock, writePayload } from './restore'
import { downloadSnapshot, fetchSyncState, uploadSnapshot } from './transport'

const BOOT_KEY = Symbol.for('docs-hub.sync')

/** What apps use to save their data at the last moment, or to ask the user to stay. */
const LEAVE_EVENTS = ['beforeunload', 'pagehide', 'visibilitychange']

/** When a restore takes longer than this, the user is asked to close other tabs. */
const SLOW_RESTORE_MS = 5_000

function warn(message: string, error?: unknown): void {
  console.warn(`[docs-hub sync] ${message}`, error ?? '')
}

function canRun(win: Window): boolean {
  try {
    return (
      win.top === win &&
      win.isSecureContext &&
      // Without databases() a snapshot would lack IndexedDB, and restoring it would delete the other devices' data.
      typeof win.indexedDB?.databases === 'function' &&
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
  // Asked before the app's first script runs, so it only sees what earlier visits left.
  const noLocalStorage = fingerprint === '[]'
  const databases = databaseNames(win.indexedDB, exclude).catch(() => ['unknown'])
  const showNotice = createNotices(win, async (kind) => {
    teardown()
    // "Use the other version" also means: over what was changed here meanwhile. The next load keeps that in the history.
    if (kind === 'newer') await metaStore.update(() => ({ changedAt: null })).catch(() => {})
    win.location.reload()
  })
  let hubPage: string | null = null

  const loop = createSyncLoop({
    async prepare(gen) {
      const createdAt = Date.now()
      const { payload, fingerprint: taken } = await withStorageLock(win.navigator, 'shared', async () => {
        // A restore that another tab began and did not finish: the storage may be half old, half new.
        if (await metaStore.pendingRestore()) throw new Error('a restore is not finished')
        return collectSnapshot(win, createEncodeContext(SYNC_MAX_PAYLOAD_BYTES), exclude)
      })
      fingerprint = taken
      return preparePayload(payload, gen, createdAt)
    },
    upload: (snap, ids, reason, keepalive) => uploadSnapshot(fetchFn, snap, ids, { reason, keepalive }),
    async download(snapshot) {
      const chunks = await downloadSnapshot(fetchFn, snapshot)
      parsePayload(joinChunks(chunks))
      return chunks
    },
    loadMeta: () => metaStore.load(),
    updateMeta: (change) => metaStore.update(change),
    stageRestore: (restore) => metaStore.stageRestore(restore),
    cancelRestore: () => metaStore.finishRestore({}),
    reloadToRestore,
    startedEmpty: async () => 'userActivation' in win.navigator && noLocalStorage && (await databases).length === 0,
    // Missing in old browsers: then no change gets a time, and a conflict keeps the other device's data.
    userActive: () => win.navigator.userActivation?.hasBeenActive ?? false,
    sinceOpen: () => win.performance.now(),
    notify: (kind) => showNotice(kind, hubPage),
    localStorageChanged() {
      const now = readFingerprint()
      return now !== fingerprint
    },
    isVisible: () => doc.visibilityState === 'visible',
    now: () => Date.now(),
    emit(detail) {
      // The loop stops itself on 401/403/…: remove the patches, listeners and the interval too.
      if (detail.type === 'disabled') teardown()
      dispatch(detail)
    },
  })

  let leaving = false
  // Registered before any listener of the app: on the window, browsers call them in this order, capturing or not.
  for (const type of LEAVE_EVENTS) {
    win.addEventListener(type, (event) => leaving && event.stopImmediatePropagation(), true)
  }

  const uninstall = installCapture(captureTargetsOf(win), loop.markDirty)
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') void loop.flush('hidden')
  }
  const onPageHide = () => void loop.flush('pagehide')
  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('storage', (event) => {
    // Another tab is about to replace the storage under this app: get out of its way (see the end of this file).
    if (event.key === RESTORE_FLAG && event.newValue !== null) leave()
  })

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

  function reloadToRestore(): void {
    win.localStorage.setItem(RESTORE_FLAG, '1')
    leave()
  }

  /**
   * Reloads the page. The old document stays alive until the new one arrives; nothing may be changed in it any more,
   * neither by the user nor by an app that saves what it has in memory while it is left.
   */
  function leave(): void {
    teardown()
    leaving = true
    if (doc.body) doc.body.inert = true
    showRestoreScreen(win)
    win.location.reload()
  }

  connect({
    fetchState: () => fetchSyncState(fetchFn),
    offline: () => void loop.offline(),
    async enable(state) {
      hubPage = state.hubPage
      // Normally the flag is seen before the app runs; it can be missing when something emptied localStorage.
      const pending = await metaStore.pendingRestore()
      if (pending) {
        // Once by itself: if the flag keeps disappearing, the page would reload for ever.
        if (pending.resumed) return showRestoreScreen(win, 'failed', reloadToRestore)
        await metaStore.stageRestore({ ...pending, resumed: true })
        return reloadToRestore()
      }
      await loop.start(state)
      if (!tornDown) interval = setInterval(() => void loop.tick(), RECONCILE_INTERVAL_MS)
    },
    disable(status) {
      loop.disable()
      teardown()
      dispatch({ type: 'disabled', status })
    },
    stopped: () => tornDown,
    events: win,
    warn,
  }).catch((error: unknown) => warn('start failed', error))
}

function restoreIsPending(win: Window): boolean {
  try {
    return win.localStorage.getItem(RESTORE_FLAG) !== null
  } catch {
    return false
  }
}

/** Keeps the app from running on storage that is being replaced: the parser is still right behind this script. */
function skipPage(win: Window): void {
  try {
    // Everything that follows becomes hidden text. stop() alone also works, but Chromium never paints a page stopped so
    // early, and the user would wait in front of nothing.
    win.document.write('<plaintext hidden>')
  } catch {
    win.stop()
  }
}

/** Writes the pending restore instead of running the app, then loads the page again. */
async function restoreThenReload(win: Window, extraExclude: SyncExclude): Promise<void> {
  skipPage(win)
  showRestoreScreen(win)
  // Another tab can hold the lock or a database. Nothing is lost by waiting: the restore goes on when that tab closes.
  const slow = setTimeout(() => showRestoreScreen(win, 'blocked'), SLOW_RESTORE_MS)
  try {
    await withStorageLock(win.navigator, 'exclusive', () =>
      finishPendingRestore(createMetaStore(win.indexedDB), (payload) =>
        writePayload(win, payload, createExcludeMatcher(extraExclude)),
      ),
    )
    win.localStorage.removeItem(RESTORE_FLAG)
    win.location.reload()
  } catch (error) {
    clearTimeout(slow)
    warn('the restore could not be finished', error)
    showRestoreScreen(win, 'failed', () => win.location.reload())
  }
}

try {
  if (canRun(window)) {
    // Read synchronously: document.currentScript is only set while this classic script runs.
    const extra = parseExcludeAttribute(document.currentScript?.getAttribute(SYNC_EXCLUDE_ATTRIBUTE) ?? null)
    if (!extra) warn(`invalid ${SYNC_EXCLUDE_ATTRIBUTE}: sync is off for this page`)
    else if (restoreIsPending(window)) void restoreThenReload(window, extra)
    else boot(window, extra)
  }
} catch (error) {
  warn('disabled after an unexpected error', error)
}
