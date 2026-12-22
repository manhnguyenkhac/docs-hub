// The hub's service worker (D-25): it lets the app shell open without a network, and nothing else. vite-plugin-pwa
// builds it (vite.config.ts) and puts the list of built files in `self.__WB_MANIFEST`; main.tsx registers it.
//
// - Page loads go to the network first, so online the owner always runs the newest deploy: an old shell can never trap
//   them. The precached shell is only for when the network fails.
// - A new version takes over at once (skipWaiting + claim) and deletes the older precaches. Open tabs are not reloaded:
//   a tab left on the old version gets the new one at its next page load.
// - Requests to the Worker (/api/*, /go/*) are never answered or stored here, sign-in callbacks included. The saved
//   catalog is the app's own (lib/saved-catalog.ts).

interface PrecacheEntry {
  url: string
  /** MD5 of a file whose name does not change; null for the hashed names in assets/. */
  revision: string | null
}
declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: PrecacheEntry[] }

const PRECACHE = self.__WB_MANIFEST
const INDEX = 'index.html'
/** Asked for as `/`: static assets answer /index.html with a redirect, which a page load may not be served from. */
const SHELL_PATH = '/'
const pathOf = (url: string) => (url === INDEX ? SHELL_PATH : `/${url}`)
const PRECACHED_PATHS = new Set(PRECACHE.map(({ url }) => pathOf(url)))

const CACHE_PREFIX = 'docs-hub-shell-'
/** index.html names the other files by their hashes, so its revision identifies the whole build. */
const CACHE = CACHE_PREFIX + PRECACHE.find(({ url }) => url === INDEX)?.revision

/** Same paths as `assets.run_worker_first` in wrangler.jsonc. */
const WORKER_PATHS = /^\/(api|go)(\/|$)/

/** Stores every file of this build, or fails as a whole: then the previous service worker stays. */
async function precache(): Promise<void> {
  const cache = await caches.open(CACHE)
  await Promise.all(
    PRECACHE.map(async ({ url, revision }) => {
      const path = pathOf(url)
      // A name that stays the same between builds must not come from the HTTP cache.
      const response = await fetch(path, { cache: revision === null ? 'default' : 'reload' })
      // A missing file is answered with index.html and status 200: stored as a script, it would break the offline app.
      const isHtml = response.headers.get('content-type')?.startsWith('text/html') ?? false
      if (!response.ok || isHtml !== (path === SHELL_PATH)) throw new Error(`Cannot precache ${path}`)
      await cache.put(path, response)
    }),
  )
}

async function deleteOldPrecaches(): Promise<void> {
  const names = await caches.keys()
  await Promise.all(
    names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE).map((n) => caches.delete(n)),
  )
}

const precached = (path: string) => caches.match(path, { cacheName: CACHE, ignoreVary: true })

async function networkThenShell(request: Request): Promise<Response> {
  try {
    return await fetch(request)
  } catch (error) {
    const shell = await precached(SHELL_PATH)
    if (shell) return shell
    throw error
  }
}

self.addEventListener('install', (event) => event.waitUntil(precache().then(() => self.skipWaiting())))
self.addEventListener('activate', (event) => event.waitUntil(deleteOldPrecaches().then(() => self.clients.claim())))

self.addEventListener('fetch', (event) => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  if (request.method !== 'GET' || origin !== self.location.origin || WORKER_PATHS.test(pathname)) return
  if (request.mode === 'navigate') {
    event.respondWith(networkThenShell(request))
  } else if (PRECACHED_PATHS.has(pathname)) {
    event.respondWith(precached(pathname).then((response) => response ?? fetch(request)))
  }
})
