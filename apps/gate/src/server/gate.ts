// The access gate in front of every file of a page (docs/ARCHITECTURE.md §4.5, D-20). Default deny: a file is served
// only after the rule of the page said so; any error or missing setting refuses the request.
import { GATE_GRANT_PATH, GATE_LOGIN_PATH } from '@docs-hub/shared/gate'
import { SYNC_SCRIPT_PATH, SYNC_SNAPSHOT_PATH, SYNC_STATE_PATH } from '../sync-protocol.ts'
import { AccessLog } from './access-log.ts'
import { type GateConfig, GateSetupError, readConfig } from './config.ts'
import { readSession, type Session } from './cookie.ts'
import { handleGrant, hubGoUrl } from './grant.ts'
import { handleLogin } from './login.ts'
import { PAGE_INFO_PATH, PageCache } from './page-cache.ts'
import { isNavigation } from './request.ts'
import {
  accessRequired,
  gone,
  linkRequired,
  notFound,
  passwordForm,
  protectResponse,
  redirect,
  unavailable,
} from './responses.ts'
import { openShareLink, shareTokenOf } from './share-link.ts'
import type { PageRule } from './store.ts'
import { handleSync } from './sync.ts'
import { type GateContext, logAccess, type Visit } from './visit.ts'

/** The gate of one isolate; `functions/_middleware.ts` makes one, tests make as many as they need. */
export function createGate(): (context: GateContext) => Promise<Response> {
  const cache = new PageCache()
  const log = new AccessLog()
  return async (context) => {
    let config: GateConfig | null = null
    try {
      config = readConfig(context.env)
      const visit = await startVisit(context, config, cache, log)
      return await answerVisit(visit, cache)
    } catch (error) {
      // Only our own messages are logged: others could quote a query or a header.
      const reason = error instanceof GateSetupError ? error.message : error instanceof Error ? error.name : 'unknown'
      console.error(`gate: refused a request: ${reason}`)
      return unavailable(context.request, config?.hubOrigin ?? null)
    }
  }
}

async function startVisit(context: GateContext, config: GateConfig, cache: PageCache, log: AccessLog): Promise<Visit> {
  const { request, env } = context
  const db = env.DB
  const now = Date.now()
  const url = new URL(request.url)
  const { slug, commit } = await cache.page(env, request.url)
  const cookie = await readSession(config.cookieSecret, slug, request.headers.get('Cookie'), now)

  // A visitor with a new share link must not meet the rule from before the owner shared the page.
  const known = shareTokenOf(request, url) === null ? cache.knownRule(slug, now) : undefined
  let rule = known ?? (await cache.loadRule(db, slug, now))
  let session = cookie && (await opens(cookie, rule)) ? cookie : null
  if (cookie && !session && known) {
    // A cookie we signed does not fit the cached rule: the rule may have changed since, and another isolate may have
    // just made this cookie. Without a fresh look the owner would bounce between hub and page until the cache expires.
    rule = await cache.loadRule(db, slug, now)
    session = (await opens(cookie, rule)) ? cookie : null
  }
  return { context, request, url, config, db, slug, commit, rule, session, now, log }

  async function opens(candidate: Session, current: PageRule): Promise<boolean> {
    if (candidate.credVersion !== current.credVersion) return false
    if (candidate.kind === 'owner') return true
    // A password or link cookie counts only while the page has that visibility.
    if (candidate.kind !== current.visibility) return false
    return candidate.kind !== 'link' || cache.isLinkActive(db, slug, candidate.linkId, now)
  }
}

async function answerVisit(visit: Visit, cache: PageCache): Promise<Response> {
  const { request, url, config, rule, session } = visit
  if (rule.visibility === 'gone') {
    if (isNavigation(request)) logAccess(visit, 'denied')
    return gone(request, config.hubOrigin)
  }
  if (url.pathname === '/__hub' || url.pathname.startsWith('/__hub/')) {
    const answer = await answerHubPath(visit, cache)
    if (answer) return answer
  }
  if (rule.visibility === 'public') return fetchFile(visit, request)

  const token = rule.visibility === 'link' ? shareTokenOf(request, url) : null
  if (token !== null) {
    const opened = await openShareLink(visit, token)
    if (opened) return opened
  }
  return session ? serveFile(visit, session) : refuse(visit)
}

/** The hub's own paths on a page; null for its static files, which are protected like every other file. */
async function answerHubPath(visit: Visit, cache: PageCache): Promise<Response | null> {
  switch (visit.url.pathname) {
    case PAGE_INFO_PATH:
    case SYNC_SCRIPT_PATH:
      return null
    case GATE_GRANT_PATH:
      return handleGrant(visit, cache)
    case GATE_LOGIN_PATH:
      return handleLogin(visit, cache)
    case SYNC_STATE_PATH:
    case SYNC_SNAPSHOT_PATH:
      return handleSync(visit)
    default:
      return notFound(visit.request, visit.config.hubOrigin)
  }
}

/** Conditional and range requests would give 304 or partial answers; a protected file is always sent whole. */
const PARTIAL_REQUEST_HEADERS = [
  'If-None-Match',
  'If-Modified-Since',
  'If-Match',
  'If-Unmodified-Since',
  'If-Range',
  'Range',
]

/** Makes the keys of the asset server's cache unique per deployment; it finds files by their path alone. */
const DEPLOYMENT_PARAM = '__hub_deploy'

/**
 * A file of the page from the asset server. That keeps what it served in a cache for a week, keyed by the whole URL, and
 * answers from there before a 404: a file removed from the page, or of the page that had this slug before, would stay
 * readable. A query with the commit gives every deployment its own keys; redirects get the page's own address back.
 */
async function fetchFile(visit: Visit, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const marker = `${DEPLOYMENT_PARAM}=${visit.commit}`
  url.search = url.search ? `${url.search}&${marker}` : marker
  const file = await visit.context.next(new Request(url, request))
  const location = file.headers.get('Location')
  if (location === null || !location.includes(marker)) return file
  const response = new Response(file.body, file)
  // The asset server puts the request's query at the end of the address, before a fragment of a _redirects rule.
  response.headers.set('Location', location.replace(new RegExp(`[?&]${marker}(?=#|$)`), ''))
  return response
}

async function serveFile(visit: Visit, session: Session): Promise<Response> {
  const { request, config } = visit
  const headers = new Headers(request.headers)
  for (const name of PARTIAL_REQUEST_HEADERS) headers.delete(name)
  const response = protectResponse(await fetchFile(visit, new Request(request, { headers })), config.hubOrigin)
  const isHtml = /^text\/html\b/i.test(response.headers.get('Content-Type') ?? '')
  if (request.method === 'GET' && isNavigation(request) && isHtml) logAccess(visit, session.kind)
  return response
}

function refuse(visit: Visit): Response {
  const { request, url, config, rule } = visit
  if (!isNavigation(request)) return accessRequired(request, config.hubOrigin)
  logAccess(visit, 'denied')
  switch (rule.visibility) {
    case 'password':
      return passwordForm(request, config.hubOrigin, url.pathname)
    case 'link':
      return linkRequired(request, config.hubOrigin)
    default:
      return redirect(302, hubGoUrl(visit, url.pathname))
  }
}
