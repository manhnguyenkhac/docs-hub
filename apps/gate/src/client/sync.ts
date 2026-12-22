// Entry of /__hub/sync.js, injected first in <head> of pages with `sync: true` (docs/ARCHITECTURE.md §4.6, D-45).
// It must never throw into the page and never delay it: patches are installed synchronously, everything else
// runs asynchronously.

import { excludedNames, excludeFingerprint } from '@docs-hub/shared/sync-exclude'
import {
  SYNC_EVENT,
  SYNC_EXCLUDE_ATTRIBUTE,
  SYNC_MAX_PAYLOAD_BYTES,
  SYNC_META_DB,
  type SyncEventDetail,
  type SyncExclude,
} from '../sync-protocol'
import { captureTargetsOf, installCapture } from './capture'
import { createEncodeContext } from './codec'
import { collectSnapshot, databaseNames, localStorageFingerprint } from './collect'
import { connect } from './connect'
import { createExcludeMatcher, parseExcludeAttribute } from './exclude'
import { watchInput } from './input'
import { createSyncLoop, RECONCILE_INTERVAL_MS } from './loop'
import { createMetaStore, UNKNOWN_DATA } from './meta'
import { createNotices, isNotice, showRestoreScreen } from './notice'
import { joinChunks, NOTHING, parsePayload, preparePayload, serializePayload, sha256Hex } from './payload'
import {
  clearRestoreFlag,
  dropRestore,
  finishPendingRestore,
  OPEN_WITHOUT_SYNC,
  OPENED_WITHOUT_SYNC,
  RESTORE_FLAG,
  RESTORE_PENDING,
  withStorageLock,
  writePayload,
} from './restore'
import { downloadSnapshot, fetchSyncState, uploadSnapshot } from './transport'

const BOOT_KEY = Symbol.for('docs-hub.sync')

/** What apps use to save their data at the last moment, or to ask the user to stay. */
const LEAVE_EVENTS = ['beforeunload', 'pagehide', 'visibilitychange']

/** When a restore takes longer than this, the user is asked to close other tabs. */
const SLOW_RESTORE_MS = 5_000

/** What a page load that writes a restore tells the next one: the tries it returned, or that it could not finish. */
const RESTORE_MARK = SYNC_META_DB
const UNFINISHED = 'unfinished'

function warn(message: string, error?: unknown): void {
  console.warn(`[docs-hub sync] ${message}`, error ?? '')
}

/** Not setItem: the patched one does nothing while the page is being left. */
function setFlag(win: Window, value: string): void {
  win.localStorage[RESTORE_FLAG] = value
}

/** Also in the metadata: an app that empties localStorage must not let a later load write the restore over its data. */
async function reloadWithoutSync(win: Window): Promise<void> {
  try {
    await createMetaStore(win.indexedDB).markRestore('given-up')
  } catch (error) {
    warn('the choice to open without sync is only kept in localStorage', error)
  }
  setFlag(win, OPEN_WITHOUT_SYNC)
  win.location.reload()
}

/** In sessionStorage, which an app that deletes all its databases when it starts leaves alone. */
function setMark(win: Window, value: string): void {
  try {
    win.sessionStorage.setItem(RESTORE_MARK, value)
  } catch {
    // The metadata says the same, unless the app deletes it.
  }
}

function takeMark(win: Window): string | null {
  try {
    const mark = win.sessionStorage.getItem(RESTORE_MARK)
    win.sessionStorage.removeItem(RESTORE_MARK)
    return mark
  } catch {
    return null
  }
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

function boot(win: Window & typeof globalThis, extraExclude: SyncExclude, wasOpenedWithoutSync: boolean): void {
  const sinceInput = watchInput(win, isNotice)
  const restoreTries = Number(takeMark(win)) || 0
  const doc = win.document
  const fetchFn = win.fetch.bind(win)
  const metaStore = createMetaStore(win.indexedDB)
  const exclude = createExcludeMatcher(extraExclude)
  const defaults = createExcludeMatcher()
  // The gate takes nothing from a page with another list than the hub's. Known before anything is sent: the gate is
  // asked for its state first, and an upload while the page is left cannot wait.
  const listed = excludeFingerprint(excludedNames(extraExclude))
  let list = ''
  const fetchState = async () => {
    list = await listed
    return fetchSyncState(fetchFn, list)
  }
  const dispatch = (detail: SyncEventDetail) => win.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail }))

  const readFingerprint = (matcher = exclude) => {
    try {
      return localStorageFingerprint(win.localStorage, matcher)
    } catch {
      return ''
    }
  }
  // localStorage as of the last snapshot (or boot), to catch writes that bypass the patched methods.
  let fingerprint = readFingerprint()
  // Asked before the app's first script runs, so it only sees what earlier visits left.
  const noLocalStorage = readFingerprint(defaults) === '[]'
  const databases = databaseNames(win.indexedDB, defaults).catch(() => ['unknown'])
  const showNotice = createNotices(win, {
    async reload(kind) {
      teardown()
      if (kind === 'newer') await loop.giveWay()
      win.location.reload()
    },
    answerReset: (keep) => void loop.answerReset(keep),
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
    prepareNothing: () => preparePayload(NOTHING, 0, 0),
    fetchState,
    upload: (snap, ids, reason, keepalive) => uploadSnapshot(fetchFn, snap, ids, { reason, keepalive, exclude: list }),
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
    restoreTries,
    startedEmpty: async () => noLocalStorage && (await databases).length === 0,
    async hasExcluded() {
      if (readFingerprint(defaults) !== readFingerprint()) return true
      return (await databaseNames(win.indexedDB, defaults)).some((name) => exclude.database(name))
    },
    sinceInput,
    sinceOpen: () => win.performance.now(),
    notify: (kind) => showNotice(kind, hubPage),
    localStorageChanged() {
      const now = readFingerprint()
      return now !== fingerprint
    },
    isVisible: () => doc.visibilityState === 'visible',
    now: () => Date.now(),
    emit: dispatch,
  })

  /** The page is about to be replaced: nothing in it may change the app's data any more. */
  let leaving = false
  // Registered before any listener of the app: on the window, browsers call them in this order, capturing or not.
  for (const type of LEAVE_EVENTS) {
    win.addEventListener(type, (event) => leaving && event.stopImmediatePropagation(), true)
  }

  const uninstall = installCapture(captureTargetsOf(win), loop.markDirty, undefined, () => leaving)
  const onVisibility = () => void (doc.visibilityState === 'hidden' ? loop.flush('hidden') : loop.show())
  const onPageHide = () => void loop.flush('pagehide')
  const onPageShow = (event: PageTransitionEvent) => void (event.persisted && loop.show())
  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('pageshow', onPageShow)
  win.addEventListener('storage', (event) => {
    // Another tab is about to replace the storage under this app: get out of its way (see the end of this file).
    if (event.key === RESTORE_FLAG && event.newValue === RESTORE_PENDING) leave()
  })

  let interval: ReturnType<typeof setInterval> | undefined
  let tornDown = false
  function teardown(): void {
    tornDown = true
    loop.stop()
    if (!leaving) uninstall()
    doc.removeEventListener('visibilitychange', onVisibility)
    win.removeEventListener('pagehide', onPageHide)
    win.removeEventListener('pageshow', onPageShow)
    clearInterval(interval)
    interval = undefined
  }

  function reloadToRestore(): void {
    setFlag(win, RESTORE_PENDING)
    leave()
  }

  /**
   * The old document stays alive until the new one arrives; nothing may be changed in it any more, neither by the user
   * nor by an app that saves what it has in memory while it is left, or on a timer.
   */
  function hold(): void {
    leaving = true
    teardown()
    const freeze = () => {
      if (doc.body) doc.body.inert = true
    }
    freeze()
    // The parser may not have got there yet.
    doc.addEventListener('DOMContentLoaded', freeze)
  }

  function leave(): void {
    hold()
    showRestoreScreen(win)
    win.location.reload()
  }

  /**
   * What an earlier page load has left unfinished. Normally the flag is seen before the app runs; it can be missing when
   * something emptied localStorage. Rejects when that cannot be settled.
   */
  async function settleRestore(): Promise<void> {
    if (await metaStore.pendingRestore()) {
      await withStorageLock(win.navigator, 'exclusive', async () => {
        // Asked again: another tab may have finished it while this one waited.
        const pending = await metaStore.pendingRestore()
        if (!pending) return
        // Nothing is half-written, and the owner may have changed something since: let the loop decide as always.
        if (!pending.phase) await dropRestore(metaStore, pending)
        else if (wasOpenedWithoutSync || pending.phase === 'given-up') {
          // Nobody knows what is here now. As a device's first data it goes to the history and beats nothing; after a
          // reset of the page it counts as from before.
          const isFirstData = pending.reset === undefined
          await metaStore.finishRestore({
            ...UNKNOWN_DATA,
            fresh: isFirstData,
            startedEmpty: isFirstData,
            gaveUp: true,
          })
        } else if (pending.phase === 'writing') {
          // Once by itself: if the flag keeps disappearing, the page would reload for ever.
          await metaStore.markRestore('resumed')
          reloadToRestore()
        } else {
          hold()
          showRestoreScreen(win, 'failed', reloadToRestore, () => void reloadWithoutSync(win))
        }
      })
    }
    if (wasOpenedWithoutSync) win.localStorage.removeItem(RESTORE_FLAG)
  }
  const settled = settleRestore().catch((error: unknown) => {
    // The app works, but nothing may be pushed: its data can be half old, half new.
    warn('an unfinished restore is in the way', error)
    teardown()
  })

  connect({
    fetchState,
    offline: () => void settled.then(() => (tornDown ? undefined : loop.offline())),
    async enable(state) {
      hubPage = state.hubPage
      await settled
      if (tornDown) return
      await loop.start(state)
      if (!tornDown) interval = setInterval(() => void loop.tick(), RECONCILE_INTERVAL_MS)
    },
    disable(status) {
      void settled.then(async () => {
        if (!tornDown && !(await loop.disable(status))) teardown()
      })
      dispatch({ type: 'disabled', status })
    },
    stopped: () => tornDown,
    events: win,
    warn,
  }).catch((error: unknown) => warn('start failed', error))
}

function readFlag(win: Window): string | null {
  try {
    return win.localStorage.getItem(RESTORE_FLAG)
  } catch {
    return null
  }
}

/** Keeps the app from running on storage that is being replaced: the parser is still right behind this script. */
function skipPage(win: Window): void {
  try {
    // Everything that follows becomes hidden text. stop() alone also works, but Chromium never paints a page stopped so
    // early, and the user would wait in front of nothing. The page's own viewport is in what is skipped: without one a
    // phone draws the screen below tiny, as if for a computer.
    win.document.write('<meta name="viewport" content="width=device-width"><plaintext hidden>')
  } catch {
    win.stop()
  }
}

/** Writes the pending restore instead of running the app, then loads the page again. */
async function restoreThenReload(win: Window, extraExclude: SyncExclude): Promise<void> {
  skipPage(win)
  showRestoreScreen(win)
  const exclude = createExcludeMatcher(extraExclude)
  const hasFailed = takeMark(win) === UNFINISHED
  // Another tab can hold the lock or a database. Nothing is lost by waiting: the restore goes on when that tab closes.
  const slow = setTimeout(() => showRestoreScreen(win, 'blocked'), SLOW_RESTORE_MS)
  try {
    const tries = await withStorageLock(win.navigator, 'exclusive', () =>
      finishPendingRestore(createMetaStore(win.indexedDB), {
        write: (payload, isErase) => writePayload(win, payload, isErase ? createExcludeMatcher() : exclude),
        async checksum() {
          const { payload } = await collectSnapshot(win, createEncodeContext(SYNC_MAX_PAYLOAD_BYTES), exclude)
          return sha256Hex(serializePayload(payload))
        },
      }),
    )
    if (tries) setMark(win, String(tries))
    clearRestoreFlag(win.localStorage)
    win.location.reload()
  } catch (error) {
    clearTimeout(slow)
    warn('the restore could not be finished', error)
    setMark(win, UNFINISHED)
    // The second time, trying again may never help: the owner must be able to use the page.
    const giveUp = hasFailed ? () => void reloadWithoutSync(win) : undefined
    showRestoreScreen(win, 'failed', () => win.location.reload(), giveUp)
  }
}

try {
  if (canRun(window)) {
    // Whatever this tag decides holds for the page: a second one, perhaps without the list, must not start sync.
    Object.defineProperty(window, BOOT_KEY, { value: true })
    // Read synchronously: document.currentScript is only set while this classic script runs.
    const extra = parseExcludeAttribute(document.currentScript?.getAttribute(SYNC_EXCLUDE_ATTRIBUTE) ?? null)
    const flag = readFlag(window)
    if (!extra) warn(`invalid ${SYNC_EXCLUDE_ATTRIBUTE}: sync is off for this page`)
    else if (flag === OPEN_WITHOUT_SYNC) setFlag(window, OPENED_WITHOUT_SYNC)
    else if (flag === null || flag === OPENED_WITHOUT_SYNC) boot(window, extra, flag !== null)
    else void restoreThenReload(window, extra)
  }
} catch (error) {
  warn('disabled after an unexpected error', error)
}
