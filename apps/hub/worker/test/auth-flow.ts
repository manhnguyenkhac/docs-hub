// Test helper only: drives the browser side of the GitHub sign-in against a request handler (Better Auth's
// `auth.handler` or the Worker's fetch): start the flow, then come back to the callback with the fake's code.

export type Handler = (request: Request) => Promise<Response>

export const TEST_HUB_ORIGIN = 'https://hub.test'

/** A minimal cookie jar: name → value, applying Set-Cookie deletions (Max-Age=0 or an empty value). */
export class CookieJar {
  readonly values = new Map<string, string>()

  store(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';')
      const index = pair.indexOf('=')
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a))
      if (expired || value === '') this.values.delete(name)
      else this.values.set(name, value)
    }
  }

  header(): string {
    return [...this.values].map(([name, value]) => `${name}=${value}`).join('; ')
  }
}

export interface SignInResult {
  /** Response of POST /api/auth/sign-in/social. */
  start: Response
  /** The GitHub authorize URL the hub sent the browser to. */
  authorizeURL: URL
  /** Response of GET /api/auth/callback/github. */
  callback: Response
  jar: CookieJar
}

export interface SignInOptions {
  jar?: CookieJar
  /** Sent as cf-connecting-ip (IPv6 documentation range in tests). */
  ip?: string
  /** Changes the `state` returned to the callback (tampering tests). */
  state?: (state: string) => string
}

export function startSignIn(handler: Handler, jar: CookieJar, ip = '2001:db8::1', origin = TEST_HUB_ORIGIN) {
  return handler(
    new Request(`${TEST_HUB_ORIGIN}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'cf-connecting-ip': ip, Cookie: jar.header() },
      body: JSON.stringify({ provider: 'github', callbackURL: '/', errorCallbackURL: '/login' }),
    }),
  )
}

let ipCounter = 0

/** A client IP in its own IPv6 /64 (documentation range), so the Worker's sign-in rate limit never trips in tests. */
export function freshTestIp(): string {
  ipCounter++
  return `2001:db8:${ipCounter.toString(16)}::1`
}

/** A sign-in the browser has started (state cookie stored) and not yet brought back from GitHub. */
export interface PendingSignIn {
  start: Response
  authorizeURL: URL
  jar: CookieJar
  ip: string
}

export async function beginSignIn(
  handler: Handler,
  options: Omit<SignInOptions, 'state'> = {},
): Promise<PendingSignIn> {
  const jar = options.jar ?? new CookieJar()
  const ip = options.ip ?? freshTestIp()
  const start = await startSignIn(handler, jar, ip)
  if (start.status !== 200) throw new Error(`sign-in/social answered ${start.status}: ${await start.text()}`)
  jar.store(start)
  const { url } = (await start.clone().json()) as { url: string }
  return { start, authorizeURL: new URL(url), jar, ip }
}

/** Comes back to GET /api/auth/callback/github with GitHub's `code` and the state of `pending`. */
export async function completeSignIn(
  handler: Handler,
  pending: PendingSignIn,
  code: string,
  changeState?: (state: string) => string,
): Promise<Response> {
  const state = pending.authorizeURL.searchParams.get('state') ?? ''
  const callbackURL = new URL(`${TEST_HUB_ORIGIN}/api/auth/callback/github`)
  callbackURL.searchParams.set('code', code)
  callbackURL.searchParams.set('state', changeState ? changeState(state) : state)
  const callback = await handler(
    new Request(callbackURL, {
      headers: { Cookie: pending.jar.header(), 'cf-connecting-ip': pending.ip },
      redirect: 'manual',
    }),
  )
  pending.jar.store(callback)
  return callback
}

export async function signIn(handler: Handler, code: string, options: SignInOptions = {}): Promise<SignInResult> {
  const pending = await beginSignIn(handler, options)
  const callback = await completeSignIn(handler, pending, code, options.state)
  return { start: pending.start, authorizeURL: pending.authorizeURL, callback, jar: pending.jar }
}

/** The callback's redirect target, resolved against the hub origin. */
export function redirectOf(response: Response): URL {
  return new URL(response.headers.get('location') ?? '', TEST_HUB_ORIGIN)
}
