// POST /__hub/login: the form of a `password` page.
import { RETURN_PATH_PARAM, safeReturnPath, verifyPassword } from '@docs-hub/shared/gate'
import { clientIpHash } from './client-ip.ts'
import { createSessionCookie, PASSWORD_SESSION_MS } from './cookie.ts'
import type { PageCache } from './page-cache.ts'
import { isSameOrigin } from './request.ts'
import { loginRefused, methodNotAllowed, notFound, passwordForm, redirect, tooManyAttempts } from './responses.ts'
import { blockedUntil, returnAttempts, takeAttempt } from './store.ts'
import { logAccess, runLater, type Visit } from './visit.ts'

const MINUTE_MS = 60_000
/** Tries of one network on one page. */
const NETWORK_LIMIT = { max: 5, windowMs: 15 * MINUTE_MS }
/** Tries of everybody on one page: what a guesser with many addresses gets. */
const PAGE_LIMIT = { max: 50, windowMs: 60 * MINUTE_MS }

/** A password and a path, percent-encoded twice at worst. */
const MAX_FORM_BYTES = 8 * 1024

async function readForm(request: Request): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')) return null
  if (!request.body) return null
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  // Counted while reading: Content-Length can be missing.
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength
    if (size > MAX_FORM_BYTES) return null
    text += decoder.decode(chunk, { stream: true })
  }
  return new URLSearchParams(text + decoder.decode())
}

export async function handleLogin(visit: Visit, cache: PageCache): Promise<Response> {
  const { request, url, config, db, slug, now } = visit
  const { hubOrigin } = config
  if (request.method !== 'POST') return methodNotAllowed(request, hubOrigin, 'POST')
  if (!isSameOrigin(request, url.origin)) return loginRefused(request, hubOrigin, 403)
  // Not the cached rule: a password the owner has just changed must work, and the old one must not.
  const rule = await cache.loadRule(db, slug, now)
  if (rule.visibility !== 'password') return notFound(request, hubOrigin)

  const form = await readForm(request)
  if (!form) return loginRefused(request, hubOrigin, 400)
  const returnPath = safeReturnPath(form.get(RETURN_PATH_PARAM))
  // The hub trims a chosen password before hashing it, and pasted ones often bring a space or a line break.
  const password = (form.get('password') ?? '').trim()

  const network = { key: `login:${slug}:${await clientIpHash(config.cookieSecret, request)}`, ...NETWORK_LIMIT }
  const page = { key: `login:${slug}`, ...PAGE_LIMIT }
  // A locked page is only read, or every new network would write its own counter. Then the network before the page:
  // once it is blocked it cannot eat into the page's limit, so locking the page takes 10 networks.
  const retryAt =
    (await blockedUntil(db, page, now)) ?? (await takeAttempt(db, network, now)) ?? (await takeAttempt(db, page, now))
  // Not logged: blocked attempts write nothing, so a flood of them cannot use up the daily D1 writes.
  if (retryAt !== null) return tooManyAttempts(request, hubOrigin, returnPath, retryAt - now)

  if (!rule.password || !(await verifyPassword(password, config.pepper, rule.password))) {
    logAccess(visit, 'denied')
    return passwordForm(request, hubOrigin, returnPath, true)
  }
  // People behind one address share its counter; someone who knows the password has nothing left to guess.
  runLater(visit, 'returning password attempts', () => returnAttempts(db, network.key, page.key))
  const { credVersion } = rule
  const session = { kind: 'password', credVersion, expiresAt: now + PASSWORD_SESSION_MS, linkId: 0 } as const
  return redirect(303, returnPath, await createSessionCookie(config.cookieSecret, slug, session, now))
}
